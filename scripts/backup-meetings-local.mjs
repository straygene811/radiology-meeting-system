import fs from 'fs';
import path from 'path';

const CLOUD_API =
  process.env.CLOUD_MEETINGS_URL || 'https://radiology-meeting-system.vercel.app/api/meetings';
const LOCAL_API = 'http://localhost:3000/api/meetings';
const BACKUP_ROOT = path.join(process.cwd(), '歷史會議紀錄備份');

function sanitize(str, fallback = '未命名') {
  const cleaned = String(str || '')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 80) || fallback;
}

function getRocYear(m) {
  if (m.rocYear) return String(m.rocYear);
  const y = parseInt(String(m.date || '').slice(0, 4), 10);
  if (!Number.isNaN(y) && y > 1911) return String(y - 1911);
  return '未定';
}

function getCategoryLabel(catId, settings) {
  const found = (settings?.meetingCategories || []).find((c) => c.id === catId);
  return sanitize(found?.shortName || found?.name || catId || '未分類會議');
}

function formatMeetingTxt(m, catLabel) {
  const lines = [];
  lines.push('====================================================================');
  lines.push(`會議標題：${m.title || '未命名會議'}`);
  lines.push(`會議編號：${m.id || ''}`);
  lines.push(`會議組織：${catLabel}`);
  lines.push(`開會時間：${m.displayDate || `${m.date || ''} ${m.time || ''}`.trim()}`);
  lines.push(`開會地點：${m.location || ''}`);
  lines.push(`會議主席：${m.chair || ''}`);
  lines.push(`會議紀錄：${m.recorder || ''}`);
  lines.push(`會議狀態：${m.isArchived ? '已歸檔歷史紀錄' : m.status || 'published'}`);
  lines.push('====================================================================');
  lines.push('');

  const present = Array.isArray(m.presentStaffNames) ? m.presentStaffNames : [];
  const leave = Array.isArray(m.leaveStaffNames) ? m.leaveStaffNames : [];
  lines.push(`【出席人員（${present.length} 人）】`);
  lines.push(present.length ? present.join('、') : '（無）');
  if (leave.length) {
    lines.push(`【請假／值班人員（${leave.length} 人）】`);
    lines.push(leave.join('、'));
  }
  lines.push('');

  lines.push('【壹、會議議程】');
  (m.agendaItems || []).forEach((item, idx) => {
    lines.push(`  ${idx + 1}. ${item}`);
  });
  lines.push('');

  lines.push('【貳、討論事項與內容】');
  (m.discussionSections || []).forEach((sec) => {
    lines.push(`  ■ ${sec.heading || ''}`);
    (sec.bullets || []).forEach((b) => {
      if (String(b || '').trim()) lines.push(`     • ${b}`);
    });
  });
  lines.push('');

  lines.push('【參、會議決議事項】');
  (m.resolutions || []).forEach((r, idx) => {
    lines.push(`  ${idx + 1}. ${r}`);
  });
  lines.push('');

  if ((m.actionItems || []).length > 0) {
    lines.push('【肆、待辦追蹤事項】');
    m.actionItems.forEach((a, idx) => {
      lines.push(
        `  ${idx + 1}. ${a.task || ''}｜負責人：${a.assignee || '未定'}｜期限：${a.dueDate || '未定'}｜狀態：${a.status || '進行中'}`
      );
    });
    lines.push('');
  }

  const sigList = Object.values(m.signatures || {});
  const checkinList = Object.values(m.checkins || {});
  lines.push(`【伍、簽到與簽閱紀錄】（現場簽到 ${checkinList.length} 人 ／ 會後簽閱 ${sigList.length} 人）`);
  sigList.forEach((s) => {
    lines.push(`  ✓ ${s.name}｜${s.method || '已簽閱'}｜${s.signedAt || ''}${s.comment ? `｜${s.comment}` : ''}`);
  });
  if (m.rawTranscript) {
    lines.push('');
    lines.push('【陸、原始語音／速記文字】');
    lines.push(m.rawTranscript);
  }
  return lines.join('\n');
}

function csvEscape(val) {
  const s = String(val ?? '').replace(/"/g, '""');
  return `"${s}"`;
}

async function fetchData() {
  for (const [label, url] of [
    ['Vercel 雲端正式版', CLOUD_API],
    ['本機測試站', LOCAL_API]
  ]) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.meetings)) {
          return { source: label, data };
        }
      }
    } catch {}
  }

  // Offline fallback: read local data/ directory
  const localMeetingsPath = path.join(process.cwd(), 'data', 'meetings.json');
  const localSettingsPath = path.join(process.cwd(), 'data', 'settings.json');
  const localStaffPath = path.join(process.cwd(), 'data', 'staff.json');
  if (fs.existsSync(localMeetingsPath)) {
    return {
      source: '本機 data 資料夾（離線備援）',
      data: {
        meetings: JSON.parse(fs.readFileSync(localMeetingsPath, 'utf-8')),
        settings: fs.existsSync(localSettingsPath) ? JSON.parse(fs.readFileSync(localSettingsPath, 'utf-8')) : {},
        staff: fs.existsSync(localStaffPath) ? JSON.parse(fs.readFileSync(localStaffPath, 'utf-8')) : []
      }
    };
  }
  throw new Error('無法連線至雲端正式站或讀取本機資料');
}

async function main() {
  console.log('⏳ 正在從雲端抓取最新歷史會議紀錄進行本機備份...');
  const { source, data } = await fetchData();
  const meetings = data.meetings || [];
  const settings = data.settings || {};
  const staff = data.staff || [];

  fs.mkdirSync(BACKUP_ROOT, { recursive: true });

  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;

  // 1. 儲存完整系統快照 JSON（可供日後整套還原）
  const fullSnapshot = {
    backedUpAt: now.toISOString(),
    source,
    totalMeetings: meetings.length,
    meetings,
    staff,
    settings
  };
  fs.writeFileSync(
    path.join(BACKUP_ROOT, '完整系統備份_最新.json'),
    JSON.stringify(fullSnapshot, null, 2),
    'utf-8'
  );

  // 2. 逐場建立中文資料夾與檔案
  const csvRows = [
    ['民國年度', '會議組織', '開會日期', '會議標題', '主席', '紀錄人', '出席人數', '已簽核人數', '狀態', '會議編號']
      .map(csvEscape)
      .join(',')
  ];

  let attachmentCount = 0;

  for (const m of meetings) {
    const rocYear = getRocYear(m);
    const catLabel = getCategoryLabel(m.category, settings);
    const datePart = sanitize(m.date || '未定日期');
    const titlePart = sanitize(m.title || m.id || '未命名會議');
    const folderDir = path.join(BACKUP_ROOT, `${rocYear}年度`, catLabel, `${datePart}_${titlePart}`);
    fs.mkdirSync(folderDir, { recursive: true });

    // 中文 TXT 完整會議紀錄
    fs.writeFileSync(path.join(folderDir, '會議紀錄完整內容.txt'), formatMeetingTxt(m, catLabel), 'utf-8');

    // 原始 JSON
    fs.writeFileSync(path.join(folderDir, '會議紀錄原始資料.json'), JSON.stringify(m, null, 2), 'utf-8');

    // 若有內嵌圖片／附件（Base64 Data URL），同步還原成檔案備份
    const attachments = Array.isArray(m.attachments) ? m.attachments : [];
    attachments.forEach((att, idx) => {
      const urlStr = String(att?.url || '');
      const match = urlStr.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        const mime = match[1];
        const b64 = match[2];
        const ext = mime.includes('png')
          ? 'png'
          : mime.includes('pdf')
          ? 'pdf'
          : mime.includes('jpeg') || mime.includes('jpg')
          ? 'jpg'
          : 'bin';
        const baseName = sanitize(att.title || att.fileName || `會議附件_${idx + 1}`).replace(/\.[^.]+$/, '');
        const attPath = path.join(folderDir, `附件_${idx + 1}_${baseName}.${ext}`);
        fs.writeFileSync(attPath, Buffer.from(b64, 'base64'));
        attachmentCount++;
      }
    });

    csvRows.push(
      [
        `${rocYear}年度`,
        catLabel,
        m.date || '',
        m.title || '',
        m.chair || '',
        m.recorder || '',
        (m.presentStaffNames || []).length,
        Object.keys(m.signatures || {}).length,
        m.isArchived ? '已歸檔' : m.status || 'published',
        m.id || ''
      ]
        .map(csvEscape)
        .join(',')
    );
  }

  // 3. 產出 Excel 可直接開啟不亂碼的 UTF-8 BOM 總覽 CSV
  fs.writeFileSync(
    path.join(BACKUP_ROOT, '全部會議總覽清單.csv'),
    '\uFEFF' + csvRows.join('\r\n'),
    'utf-8'
  );

  // 4. 寫入最後備份紀錄日誌
  const logLine = `[${stamp}] 來源：${source}｜成功備份 ${meetings.length} 場會議紀錄、${attachmentCount} 份附件\n`;
  fs.appendFileSync(path.join(BACKUP_ROOT, '備份紀錄日誌.txt'), logLine, 'utf-8');

  console.log(`\n✅ 備份完成！（來源：${source}）`);
  console.log(`📁 備份存放資料夾：${BACKUP_ROOT}`);
  console.log(`📚 共備份 ${meetings.length} 場會議紀錄（含中文文字檔、JSON、${attachmentCount} 份附件）`);
  console.log(`📊 總覽表：${path.join(BACKUP_ROOT, '全部會議總覽清單.csv')}`);
}

main().catch((err) => {
  console.error('❌ 備份失敗：', err.message || err);
  process.exit(1);
});
