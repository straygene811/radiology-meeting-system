import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdmin } from '@/lib/auth';

function isAuthorizedOrgMaintainerStaff(staffMember) {
  if (!staffMember) return false;
  if (['director', 'chair', 'deputy', 'admin'].includes(staffMember.role)) return true;
  const titleAndNote = `${staffMember.title || ''} ${staffMember.note || ''}`;
  if (titleAndNote.includes('主任') || titleAndNote.includes('副組長') || titleAndNote.includes('系統管理')) return true;
  if (['許志賢', '林宜蓁', '鄭義成', '潘俊儒'].includes(staffMember.name)) return true;
  return false;
}

function normalizeMeetingCategoriesWithJoinTimestamps(prevCategories = [], nextCategories = []) {
  const prevMap = new Map((Array.isArray(prevCategories) ? prevCategories : []).map((c) => [c.id, c]));
  const nowIso = new Date().toISOString();

  return (Array.isArray(nextCategories) ? nextCategories : []).map((cat) => {
    const prev = prevMap.get(cat.id);
    const prevMembers = Array.isArray(prev?.members) ? prev.members : null;
    const prevJoinedMap = prev?.memberJoinedAt && typeof prev.memberJoinedAt === 'object' ? prev.memberJoinedAt : {};
    const incomingJoinedMap = cat?.memberJoinedAt && typeof cat.memberJoinedAt === 'object' ? cat.memberJoinedAt : {};
    const members = Array.from(new Set(Array.isArray(cat.members) ? cat.members.filter(Boolean) : []));

    const nextJoinedAt = {};
    members.forEach((name) => {
      if (incomingJoinedMap[name]) {
        nextJoinedAt[name] = incomingJoinedMap[name];
      } else if (prevJoinedMap[name]) {
        nextJoinedAt[name] = prevJoinedMap[name];
      } else if (prevMembers && !prevMembers.includes(name)) {
        // 原本不在該會議組織、後續由主管新加入之成員：記錄加入時間（免簽舊歷史紀錄、但可檢閱舊紀錄）
        nextJoinedAt[name] = nowIso;
      }
    });

    return {
      ...cat,
      members,
      memberJoinedAt: nextJoinedAt
    };
  });
}

export async function GET() {
  const role = await verifyAdmin();
  if (!role) {
    return NextResponse.json({ error: '未授權的存取' }, { status: 401 });
  }

  try {
    const [settings, users] = await Promise.all([
      db.read('settings.json'),
      db.read('admin_users.json')
    ]);

    return NextResponse.json({
      role,
      storageMode: db.getStorageMode(),
      settings: settings || {},
      accounts: {
        manager: { username: users?.manager?.username || 'x7260', name: users?.manager?.name || '技術主任/科主任' },
        deputy: { username: users?.deputy?.username || 'x3137a', name: users?.deputy?.name || '副組長/紀錄人' },
        maintainer: { username: users?.maintainer?.username || 'x3137', name: users?.maintainer?.name || '系統管理者' }
      }
    });
  } catch (error) {
    return NextResponse.json({ error: '讀取設定失敗' }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const role = await verifyAdmin();
    const updates = await request.json();

    // 支援技術主任 (manager)、副組長 (deputy)、系統管理者 (maintainer) 從後台或前台維護會議組織與參與人員名單
    let authorized = Boolean(role);
    if (!authorized && updates?.operatorName) {
      const staffList = (await db.read('staff.json')) || [];
      const foundStaff = staffList.find((s) => s.name === updates.operatorName);
      if (isAuthorizedOrgMaintainerStaff(foundStaff)) {
        authorized = true;
      }
    }

    if (!authorized) {
      return NextResponse.json(
        { error: '未授權的存取：僅限技術主任、副組長與系統管理者維護會議組織與人員名單' },
        { status: 401 }
      );
    }

    const currentSettings = (await db.read('settings.json')) || {};
    const { operatorName: _ignoredOp, ...cleanUpdates } = updates || {};

    if (Array.isArray(cleanUpdates.meetingCategories)) {
      cleanUpdates.meetingCategories = normalizeMeetingCategoriesWithJoinTimestamps(
        currentSettings.meetingCategories || [],
        cleanUpdates.meetingCategories
      );
    }

    const newSettings = {
      ...currentSettings,
      ...cleanUpdates
    };
    await db.write('settings.json', newSettings);
    return NextResponse.json({
      success: true,
      settings: newSettings,
      message: '會議組織與系統設定已儲存'
    });
  } catch (error) {
    return NextResponse.json({ error: '更新系統設定失敗' }, { status: 500 });
  }
}

