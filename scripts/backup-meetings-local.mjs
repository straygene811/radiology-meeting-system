import fs from 'fs';
import path from 'path';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  WidthType,
  AlignmentType,
  BorderStyle,
  ShadingType,
  ImageRun
} from 'docx';

const CLOUD_API =
  process.env.CLOUD_MEETINGS_URL || 'https://radiology-meeting-system.vercel.app/api/meetings';
const LOCAL_API = 'http://localhost:3000/api/meetings';
const BACKUP_ROOT = path.join(process.cwd(), '歷史會議紀錄備份');
const WORD_FLAT_DIR = path.join(BACKUP_ROOT, 'Word正式檔總匯');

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

function getCategoryFullName(catId, settings) {
  const found = (settings?.meetingCategories || []).find((c) => c.id === catId);
  return found?.name || found?.shortName || catId || '未分類會議';
}

function dataUrlToImageInfo(dataUrl) {
  try {
    const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!match) return null;
    const mime = match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length) return null;
    const type = mime.includes('png') ? 'png' : mime.includes('gif') ? 'gif' : 'jpg';
    return { buffer, type, mime };
  } catch {
    return null;
  }
}

async function generateMeetingDocxBuffer(meeting, settings = {}, categoryLabel = '') {
  const hospitalName = settings?.hospitalName || '新樓基督教醫院';
  const departmentName = settings?.departmentName || '影像醫學科';

  const presentList = Array.isArray(meeting.presentStaffNames) ? meeting.presentStaffNames : [];
  const leaveList = Array.isArray(meeting.leaveStaffNames) ? meeting.leaveStaffNames : [];
  const expectedCount =
    meeting.expectedCount || presentList.length + leaveList.length || presentList.length;
  const presentCount = presentList.length;
  const attendanceRate =
    expectedCount > 0 ? Math.round((presentCount / expectedCount) * 100) : 100;
  const signaturesMap = meeting.signatures || {};
  const signedList = Object.values(signaturesMap);

  const tableBorders = {
    top: { style: BorderStyle.SINGLE, size: 6, color: '64748B' },
    bottom: { style: BorderStyle.SINGLE, size: 6, color: '64748B' },
    left: { style: BorderStyle.SINGLE, size: 6, color: '64748B' },
    right: { style: BorderStyle.SINGLE, size: 6, color: '64748B' },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' }
  };

  const makeLabelCell = (text, widthPct = 18) =>
    new TableCell({
      width: { size: widthPct, type: WidthType.PERCENTAGE },
      shading: { fill: 'F1F5F9', type: ShadingType.CLEAR },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: String(text), bold: true, size: 22, font: 'Microsoft JhengHei' })]
        })
      ]
    });

  const makeValueCell = (text, widthPct = 32, colSpan = 1) =>
    new TableCell({
      width: { size: widthPct, type: WidthType.PERCENTAGE },
      columnSpan: colSpan,
      children: [
        new Paragraph({
          children: [new TextRun({ text: String(text || '—'), size: 22, font: 'Microsoft JhengHei' })]
        })
      ]
    });

  // 1. 公版基本資訊表頭
  const infoTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: tableBorders,
    rows: [
      new TableRow({
        children: [makeLabelCell('會議名稱', 18), makeValueCell(meeting.title, 82, 3)]
      }),
      new TableRow({
        children: [
          makeLabelCell('會議類別', 18),
          makeValueCell(categoryLabel || meeting.category, 32),
          makeLabelCell('開會時間', 18),
          makeValueCell(meeting.displayDate || `${meeting.date || ''} ${meeting.time || ''}`.trim(), 32)
        ]
      }),
      new TableRow({
        children: [
          makeLabelCell('開會地點', 18),
          makeValueCell(meeting.location || '影像醫學科會議室', 32),
          makeLabelCell('會議主席 / 記錄', 18),
          makeValueCell(`主席：${meeting.chair || '—'} ／ 記錄：${meeting.recorder || '—'}`, 32)
        ]
      }),
      new TableRow({
        children: [
          makeLabelCell('應到 / 實到人數', 18),
          makeValueCell(
            `應到 ${expectedCount} 人 ／ 出席 ${presentCount} 人（值班/休假 ${leaveList.length} 人）`,
            32
          ),
          makeLabelCell('出席率 / 簽閱數', 18),
          makeValueCell(`出席率：${attendanceRate}% ／ 已線上簽閱：${signedList.length} 人`, 32)
        ]
      }),
      new TableRow({
        children: [
          makeLabelCell('出席人員名單', 18),
          makeValueCell(presentList.join('、') || '詳如簽到明細', 82, 3)
        ]
      }),
      ...(leaveList.length > 0
        ? [
            new TableRow({
              children: [
                makeLabelCell('值班/休假人員', 18),
                makeValueCell(leaveList.join('、'), 82, 3)
              ]
            })
          ]
        : [])
    ]
  });

  const contentChildren = [];

  // 壹、議程
  if (Array.isArray(meeting.agendaItems) && meeting.agendaItems.length > 0) {
    contentChildren.push(
      new Paragraph({
        spacing: { before: 280, after: 120 },
        children: [
          new TextRun({
            text: '壹、會議議程主題',
            bold: true,
            size: 26,
            color: '1E3A8A',
            font: 'Microsoft JhengHei'
          })
        ]
      })
    );
    meeting.agendaItems.forEach((item) => {
      contentChildren.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [new TextRun({ text: `• ${item || ''}`, size: 22, font: 'Microsoft JhengHei' })]
        })
      );
    });
  }

  // 貳、討論內容
  contentChildren.push(
    new Paragraph({
      spacing: { before: 280, after: 120 },
      children: [
        new TextRun({
          text: '貳、會議討論內容與重點紀錄',
          bold: true,
          size: 26,
          color: '1E3A8A',
          font: 'Microsoft JhengHei'
        })
      ]
    })
  );

  (meeting.discussionSections || []).forEach((sec) => {
    contentChildren.push(
      new Paragraph({
        spacing: { before: 160, after: 80 },
        children: [
          new TextRun({
            text: String(sec?.heading || ''),
            bold: true,
            size: 24,
            color: '0F172A',
            font: 'Microsoft JhengHei'
          })
        ]
      })
    );
    (sec?.bullets || []).forEach((b) => {
      if (String(b || '').trim()) {
        contentChildren.push(
          new Paragraph({
            spacing: { after: 60 },
            indent: { left: 360 },
            children: [new TextRun({ text: `▪ ${b}`, size: 22, font: 'Microsoft JhengHei' })]
          })
        );
      }
    });
  });

  // 參、決議事項
  if (Array.isArray(meeting.resolutions) && meeting.resolutions.length > 0) {
    contentChildren.push(
      new Paragraph({
        spacing: { before: 280, after: 120 },
        children: [
          new TextRun({
            text: '參、會議決議事項',
            bold: true,
            size: 26,
            color: '1E3A8A',
            font: 'Microsoft JhengHei'
          })
        ]
      })
    );
    meeting.resolutions.forEach((res, idx) => {
      contentChildren.push(
        new Paragraph({
          spacing: { after: 80 },
          indent: { left: 240 },
          children: [
            new TextRun({ text: `${idx + 1}. ${res || ''}`, bold: true, size: 22, font: 'Microsoft JhengHei' })
          ]
        })
      );
    });
  }

  // 肆、待辦追蹤事項
  if (Array.isArray(meeting.actionItems) && meeting.actionItems.length > 0) {
    contentChildren.push(
      new Paragraph({
        spacing: { before: 280, after: 120 },
        children: [
          new TextRun({
            text: '肆、待辦追蹤事項 (Action Items)',
            bold: true,
            size: 26,
            color: '1E3A8A',
            font: 'Microsoft JhengHei'
          })
        ]
      })
    );
    const actionRows = [
      new TableRow({
        children: [
          makeLabelCell('項次', 10),
          makeLabelCell('待辦事項內容', 48),
          makeLabelCell('負責人員', 18),
          makeLabelCell('預計完成日', 12),
          makeLabelCell('進度狀態', 12)
        ]
      }),
      ...meeting.actionItems.map((item, idx) =>
        new TableRow({
          children: [
            makeValueCell(idx + 1, 10),
            makeValueCell(item.task, 48),
            makeValueCell(item.assignee, 18),
            makeValueCell(item.dueDate, 12),
            makeValueCell(item.status, 12)
          ]
        })
      )
    ];
    contentChildren.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: tableBorders,
        rows: actionRows
      })
    );
  }

  // 伍、三級主管審核簽章
  const approval = meeting.approvalChain || {};
  contentChildren.push(
    new Paragraph({
      spacing: { before: 320, after: 120 },
      children: [
        new TextRun({
          text: '伍、會議紀錄三級審核簽章',
          bold: true,
          size: 26,
          color: '1E3A8A',
          font: 'Microsoft JhengHei'
        })
      ]
    }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: tableBorders,
      rows: [
        new TableRow({
          children: [
            makeLabelCell('紀錄人呈報', 33),
            makeLabelCell('會議主席覆核', 33),
            makeLabelCell('科主任最終核准', 34)
          ]
        }),
        new TableRow({
          children: [
            makeValueCell(
              approval.recorderSubmittedBy
                ? `${approval.recorderSubmittedBy} (${approval.recorderSubmittedAt ? new Date(approval.recorderSubmittedAt).toLocaleString('zh-TW') : ''})`
                : meeting.recorder || '待呈報',
              33
            ),
            makeValueCell(
              approval.chairApprovedBy
                ? `${approval.chairApprovedBy} (${approval.chairApprovedAt ? new Date(approval.chairApprovedAt).toLocaleString('zh-TW') : ''})`
                : '待主席覆核',
              33
            ),
            makeValueCell(
              approval.directorApprovedBy
                ? `${approval.directorApprovedBy} (${approval.directorApprovedAt ? new Date(approval.directorApprovedAt).toLocaleString('zh-TW') : ''})`
                : '待科主任簽核',
              34
            )
          ]
        })
      ]
    })
  );

  // 陸、同仁線上簽到與簽閱名冊（支援嵌入電子手寫簽名）
  contentChildren.push(
    new Paragraph({
      spacing: { before: 320, after: 120 },
      children: [
        new TextRun({
          text: `陸、同仁手機線上簽到與簽閱紀錄（共 ${signedList.length} 人已簽核）`,
          bold: true,
          size: 26,
          color: '1E3A8A',
          font: 'Microsoft JhengHei'
        })
      ]
    })
  );

  if (signedList.length > 0) {
    const sigRows = [
      new TableRow({
        children: [
          makeLabelCell('姓名', 16),
          makeLabelCell('簽核方式', 20),
          makeLabelCell('簽核時間', 24),
          makeLabelCell('電子簽名 / 意見回饋', 40)
        ]
      })
    ];

    for (const sig of signedList) {
      const cellParagraphs = [];
      if (sig.signatureDataUrl) {
        const imgInfo = dataUrlToImageInfo(sig.signatureDataUrl);
        if (imgInfo) {
          cellParagraphs.push(
            new Paragraph({
              children: [
                new ImageRun({
                  data: imgInfo.buffer,
                  transformation: { width: 110, height: 42 },
                  type: imgInfo.type
                })
              ]
            })
          );
        }
      }
      if (sig.comment) {
        cellParagraphs.push(
          new Paragraph({
            children: [new TextRun({ text: String(sig.comment), size: 20, font: 'Microsoft JhengHei' })]
          })
        );
      }
      if (cellParagraphs.length === 0) {
        cellParagraphs.push(
          new Paragraph({
            children: [new TextRun({ text: '已線上詳閱確認', size: 20, font: 'Microsoft JhengHei' })]
          })
        );
      }

      sigRows.push(
        new TableRow({
          children: [
            makeValueCell(sig.name, 16),
            makeValueCell(sig.method || '手機已閱簽認', 20),
            makeValueCell(sig.signedAt ? new Date(sig.signedAt).toLocaleString('zh-TW') : '—', 24),
            new TableCell({
              width: { size: 40, type: WidthType.PERCENTAGE },
              children: cellParagraphs
            })
          ]
        })
      );
    }

    contentChildren.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: tableBorders,
        rows: sigRows
      })
    );
  }

  // 柒、會議圖片附件（如手寫稿照片）同步嵌入 Word 附錄
  const imgAttachments = (Array.isArray(meeting.attachments) ? meeting.attachments : [])
    .map((att, idx) => ({
      title: att?.title || att?.fileName || `會議附件_${idx + 1}`,
      img: dataUrlToImageInfo(att?.url)
    }))
    .filter((x) => x.img && ['png', 'jpg', 'gif'].includes(x.img.type));

  if (imgAttachments.length > 0) {
    contentChildren.push(
      new Paragraph({
        spacing: { before: 320, after: 120 },
        children: [
          new TextRun({
            text: `柒、會議附件／手寫稿影像（共 ${imgAttachments.length} 張）`,
            bold: true,
            size: 26,
            color: '1E3A8A',
            font: 'Microsoft JhengHei'
          })
        ]
      })
    );
    for (const att of imgAttachments) {
      contentChildren.push(
        new Paragraph({
          spacing: { before: 120, after: 60 },
          children: [new TextRun({ text: `📎 ${att.title}`, bold: true, size: 20, font: 'Microsoft JhengHei' })]
        }),
        new Paragraph({
          spacing: { after: 160 },
          children: [
            new ImageRun({
              data: att.img.buffer,
              transformation: { width: 460, height: 320 },
              type: att.img.type
            })
          ]
        })
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 80 },
            children: [
              new TextRun({
                text: `${hospitalName}　${departmentName}`,
                bold: true,
                size: 34,
                font: 'Microsoft JhengHei'
              })
            ]
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 240 },
            children: [
              new TextRun({
                text: meeting.title || '會議紀錄',
                bold: true,
                size: 28,
                color: '1E3A8A',
                font: 'Microsoft JhengHei'
              })
            ]
          }),
          infoTable,
          ...contentChildren
        ]
      }
    ]
  });

  return await Packer.toBuffer(doc);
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
  console.log('⏳ 正在從雲端抓取最新歷史會議紀錄並產生正式公版 Word (.docx) 檔...');
  const { source, data } = await fetchData();
  const meetings = data.meetings || [];
  const settings = data.settings || {};
  const staff = data.staff || [];

  fs.mkdirSync(BACKUP_ROOT, { recursive: true });
  fs.mkdirSync(WORD_FLAT_DIR, { recursive: true });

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

  // 2. 逐場建立中文資料夾、正式公版 Word (.docx)、純文字與原始 JSON
  const csvRows = [
    ['民國年度', '會議組織', '開會日期', '會議標題', '主席', '紀錄人', '出席人數', '已簽核人數', '狀態', '會議編號']
      .map(csvEscape)
      .join(',')
  ];

  let docxCount = 0;
  let attachmentCount = 0;
  const usedBaseKeys = new Set();

  for (const m of meetings) {
    const rocYear = getRocYear(m);
    const catLabel = getCategoryLabel(m.category, settings);
    const catFullName = getCategoryFullName(m.category, settings);
    const datePart = sanitize(m.date || '未定日期');
    const titlePart = sanitize(m.title || m.id || '未命名會議');
    let uniqueBase = `${datePart}_${titlePart}`;
    const dedupKey = `${rocYear}_${catLabel}_${uniqueBase}`;
    if (usedBaseKeys.has(dedupKey)) {
      uniqueBase = `${uniqueBase}_${sanitize(m.id || String(docxCount + 1))}`;
    }
    usedBaseKeys.add(`${rocYear}_${catLabel}_${uniqueBase}`);
    const folderDir = path.join(BACKUP_ROOT, `${rocYear}年度`, catLabel, uniqueBase);
    fs.mkdirSync(folderDir, { recursive: true });

    // A. 正式公版 Word (.docx) 檔（同時存入分類資料夾與「Word正式檔總匯」方便快速瀏覽）
    try {
      const docxBuf = await generateMeetingDocxBuffer(m, settings, catFullName);
      const docxFileName = `${uniqueBase}.docx`;
      fs.writeFileSync(path.join(folderDir, docxFileName), docxBuf);
      fs.writeFileSync(path.join(WORD_FLAT_DIR, `${rocYear}年度_${catLabel}_${docxFileName}`), docxBuf);
      docxCount++;
    } catch (err) {
      console.error(`⚠️ 產生 Word 檔失敗 (${m.title}):`, err.message);
    }

    // B. 中文 TXT 與原始 JSON
    fs.writeFileSync(path.join(folderDir, '會議紀錄完整內容.txt'), formatMeetingTxt(m, catLabel), 'utf-8');
    fs.writeFileSync(path.join(folderDir, '會議紀錄原始資料.json'), JSON.stringify(m, null, 2), 'utf-8');

    // C. 內嵌附件原圖還原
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
  const logLine = `[${stamp}] 來源：${source}｜成功備份 ${meetings.length} 場會議紀錄（產出 ${docxCount} 份公版 Word .docx 檔、${attachmentCount} 份附件）\n`;
  fs.appendFileSync(path.join(BACKUP_ROOT, '備份紀錄日誌.txt'), logLine, 'utf-8');

  console.log(`\n✅ 備份完成！（來源：${source}）`);
  console.log(`📁 備份存放資料夾：${BACKUP_ROOT}`);
  console.log(`📘 Word 正式檔總匯：${WORD_FLAT_DIR}（共 ${docxCount} 份 .docx 檔）`);
  console.log(`📚 共備份 ${meetings.length} 場會議紀錄（每場皆含公版 Word .docx、TXT、JSON 與 ${attachmentCount} 份附件）`);
}

main().catch((err) => {
  console.error('❌ 備份失敗：', err.message || err);
  process.exit(1);
});
