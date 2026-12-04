import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyAdmin } from '@/lib/auth';

function isSupervisorOrAdminStaff(staffMember) {
  if (!staffMember) return false;
  if (['director', 'chair', 'deputy', 'admin'].includes(staffMember.role)) return true;
  const titleAndNote = `${staffMember.title || ''} ${staffMember.note || ''}`;
  if (
    titleAndNote.includes('主任') ||
    titleAndNote.includes('副組長') ||
    titleAndNote.includes('系統管理')
  ) {
    return true;
  }
  if (['許志賢', '林宜蓁', '鄭義成', '潘俊儒'].includes(staffMember.name)) return true;
  return false;
}

function sortAnnouncements(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    const pinDiff = (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    const dateCmp = String(b.announceDate || '').localeCompare(String(a.announceDate || ''));
    if (dateCmp !== 0) return dateCmp;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

export async function GET() {
  try {
    const [raw, meetingsRaw] = await Promise.all([
      db.read('announcements.json'),
      db.read('meetings.json').catch(() => [])
    ]);
    const mtgCatMap = new Map(
      (Array.isArray(meetingsRaw) ? meetingsRaw : []).map((m) => [m.id, m.category])
    );
    const normalized = (Array.isArray(raw) ? raw : []).map((a) => ({
      ...a,
      category: a.category || (a.sourceMeetingId && mtgCatMap.get(a.sourceMeetingId)) || 'dept'
    }));
    const announcements = sortAnnouncements(normalized);
    return NextResponse.json({
      success: true,
      count: announcements.length,
      announcements
    });
  } catch (error) {
    console.error('Announcements GET Error:', error);
    return NextResponse.json({ error: '讀取公告區資料失敗' }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { action = 'create', operatorName = '' } = body;

    const adminRole = await verifyAdmin();
    const staffList = (await db.read('staff.json')) || [];
    const cleanOperator = String(operatorName || '').trim();
    const staffObj = cleanOperator ? staffList.find((s) => s.name === cleanOperator) : null;
    // 若由前台送出（有帶入 operatorName），嚴格依該前台人員身分判定主管權限，避免瀏覽器殘留後台 Cookie 誤放行一般人員；
    // 若由管理後台送出（未帶入 operatorName），則依後台登入驗證 adminRole 判定。
    const isManager = cleanOperator ? isSupervisorOrAdminStaff(staffObj) : Boolean(adminRole);

    const raw = await db.read('announcements.json');
    let list = Array.isArray(raw) ? [...raw] : [];

    // 1. 新增公告（支援會議紀錄反白右鍵「設為公告」或主管直接新增公告）
    if (action === 'create') {
      const canCreate = isManager || Boolean(staffObj);
      if (!canCreate) {
        return NextResponse.json({ error: '請先登入人員帳號後再發布公告' }, { status: 401 });
      }

      const content = String(body.content || '').trim();
      if (!content) {
        return NextResponse.json({ error: '公告內容不可為空' }, { status: 400 });
      }

      const now = new Date();
      const todayStr = now.toISOString().slice(0, 10);
      const announceDate = String(body.announceDate || todayStr).trim() || todayStr;
      const defaultCreator =
        cleanOperator ||
        (adminRole === 'manager'
          ? '林宜蓁 技術主任'
          : adminRole === 'deputy'
          ? '副組長'
          : adminRole === 'maintainer'
          ? '潘俊儒'
          : '科內人員');

      const newItem = {
        id: `ANN-${todayStr.replace(/-/g, '')}-${String(now.getTime()).slice(-5)}`,
        category: String(body.category || 'dept').trim() || 'dept',
        title: String(body.title || '').trim(),
        content,
        announceDate,
        isPinned: Boolean(isManager && body.isPinned),
        sourceMeetingId: String(body.sourceMeetingId || '').trim(),
        sourceMeetingTitle: String(body.sourceMeetingTitle || '').trim(),
        createdBy: String(body.createdBy || defaultCreator).trim(),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString()
      };

      list = sortAnnouncements([newItem, ...list]);
      await db.write('announcements.json', list);

      return NextResponse.json({
        success: true,
        item: newItem,
        announcements: list,
        message: `📢 已成功設為科內公告（公告日期：${announceDate}）！`
      });
    }

    // 以下維護操作（編輯、置頂、刪除）僅限主管（技術主任、科主任、副組長、系統管理者）
    if (!isManager) {
      return NextResponse.json(
        { error: '未授權的存取：僅限主管（技術主任、副組長、管理者）維護或刪除公告區內容' },
        { status: 403 }
      );
    }

    if (action === 'update') {
      const { id } = body;
      const idx = list.findIndex((a) => a.id === id);
      if (idx < 0) {
        return NextResponse.json({ error: '找不到指定的公告' }, { status: 404 });
      }
      const content = String(body.content ?? list[idx].content).trim();
      if (!content) {
        return NextResponse.json({ error: '公告內容不可為空' }, { status: 400 });
      }
      const announceDate = String(body.announceDate || list[idx].announceDate || new Date().toISOString().slice(0, 10)).trim();
      list[idx] = {
        ...list[idx],
        category: body.category !== undefined ? (String(body.category || 'dept').trim() || 'dept') : (list[idx].category || 'dept'),
        title: body.title !== undefined ? String(body.title || '').trim() : list[idx].title,
        content,
        announceDate,
        isPinned: body.isPinned !== undefined ? Boolean(body.isPinned) : list[idx].isPinned,
        updatedBy: cleanOperator || adminRole || list[idx].createdBy,
        updatedAt: new Date().toISOString()
      };
      list = sortAnnouncements(list);
      await db.write('announcements.json', list);
      return NextResponse.json({
        success: true,
        item: list.find((a) => a.id === id),
        announcements: list,
        message: '✅ 公告內容已更新！'
      });
    }

    if (action === 'toggle_pin') {
      const { id } = body;
      const idx = list.findIndex((a) => a.id === id);
      if (idx < 0) {
        return NextResponse.json({ error: '找不到指定的公告' }, { status: 404 });
      }
      const nextPin = !list[idx].isPinned;
      list[idx] = {
        ...list[idx],
        isPinned: nextPin,
        updatedAt: new Date().toISOString()
      };
      list = sortAnnouncements(list);
      await db.write('announcements.json', list);
      return NextResponse.json({
        success: true,
        announcements: list,
        message: nextPin ? '📌 已將此公告設為置頂！' : '已取消公告置頂'
      });
    }

    if (action === 'delete') {
      const { id } = body;
      const exists = list.some((a) => a.id === id);
      if (!exists) {
        return NextResponse.json({ error: '找不到指定的公告' }, { status: 404 });
      }
      list = list.filter((a) => a.id !== id);
      await db.write('announcements.json', list);
      return NextResponse.json({
        success: true,
        announcements: list,
        message: '🗑️ 已刪除該筆公告'
      });
    }

    return NextResponse.json({ error: '未知的操作' }, { status: 400 });
  } catch (error) {
    console.error('Announcements POST Error:', error);
    return NextResponse.json({ error: '維護公告區失敗，請稍後再試' }, { status: 500 });
  }
}
