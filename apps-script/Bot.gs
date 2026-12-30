/**
 * 易靈子 - 六十四卦抽卡 LINE Bot v3
 *
 * LINE → Apps Script（本檔）→ OpenRouter 解卦 → 回傳卡片
 * 卡片、模板、參數、點數、紀錄都放在同一份 Google 試算表
 */

// 版本紀錄，最新的放最上面；/版本 指令、卡片頁尾與健康檢查都讀這裡。
// 代號取自《易經》大象傳：新功能換一卦，只修正錯誤（第三碼）沿用原代號。
const RELEASES = [
  { version: '3.4.0', date: '2026-12-30', hexagram: '同人', codename: '天與火', meaning: '志同道合，一起看',
    notes: ['新增「/合卦」：邀朋友各抽一張，兩張合起來看', '隔天看運勢時，可以回報昨天那張準不準，累積自己的準度紀錄', '修正「給你的話」的小圖示偶爾變成警告符號', '智者換新面孔：赤鸞夫人、松雲老人、空弦登場'] },
  { version: '3.3.0', date: '2026-12-29', hexagram: '賁', codename: '山下有火', meaning: '火光映山，文采煥然',
    notes: ['只輸入「/抽卡」就送上今日運勢，每天一張，不扣次數', '卡片換上夜空鎏金新裝，並畫出卦爻', '新增六十四卦圖鑑，每抽到新卦就點亮一格', '連續七天看運勢，送一點進階點數', '進階解卦加長成六段：處境、行動三步、兩種走法都說清楚', '抽完卡可以按「想多聊聊這張卡」，找慧敏繼續聊'] },
  { version: '3.2.0', date: '2026-12-26', hexagram: '觀', codename: '風行地上', meaning: '風過大地，處處可見',
    notes: ['新增「/版本」，可查看版本與更新紀錄', '每個版本以一卦為代號', '解卦卡片與說明會標出版本'] },
  { version: '3.1.0', date: '2026-12-26', hexagram: '兌', codename: '麗澤', meaning: '兩澤相連，彼此滋潤而喜悅',
    notes: ['新增歡樂模式，只用免費模型', '卡片最下方標出實際使用的模型'] },
  { version: '3.0.1', date: '2026-12-22', hexagram: '復', codename: '雷在地中', meaning: '一陽來復，沉寂後重新啟動',
    notes: ['修正與 LINE 的連線回應'] },
  { version: '3.0.0', date: '2026-12-22', hexagram: '復', codename: '雷在地中', meaning: '一陽來復，沉寂後重新啟動',
    notes: ['修復卡片送不出去、解讀空白', '模型忙線會自動換下一個', '解讀或送達失敗都不扣點', '卡片重新設計，新增紀錄與說明'] },
  { version: '2.0.0', date: '2026-04', hexagram: '蒙', codename: '山下出泉', meaning: '泉水初湧，剛剛起步',
    notes: ['點數制、智者選擇、圖文卡片'] }
];
const BOT_VERSION = RELEASES[0].version;

// ═══════════════════════════════════════════════════════
// 常數與設定
// ═══════════════════════════════════════════════════════

const SHEET_NAMES = {
  PARAMS:      'Parameters',
  LOGS:        'Logs',
  CARDS:       '64Cards',
  COLORS:      'ColorMap',
  FLEX:        'FlexTemplate',
  ADS:         'Ads',
  USERS:       'UserPreferences',
  POINTS:      'UserPoints',
  JOURNEY:     'Journey',
  RATINGS:     'Ratings',
  PAIRS:       'Pairs'
};

// AI 重試：依序試 FREE_MODELS 的每個模型，整輪失敗再試一輪；超過時間就停
const AI_ROUNDS         = 2;
const AI_TIME_BUDGET_MS = 40000;
const DEFAULT_MODELS    = ['google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free', 'nvidia/nemotron-3.5-super-vl:free', 'nvidia/nemotron-3.5-lightning:free'];
const MAX_QUESTION_CHARS = 200;

// ── 所有數值參數皆從 Parameters 工作表讀取，以下為程式端的預設值 ──
// 若 Parameters 工作表有對應欄位，會自動覆蓋這裡的預設值
const PARAM_DEFAULTS = {
  FREE_REPLY_MAX_CHARS: 150,  // 免費版 AI 回應字數上限
  PAID_REPLY_MAX_CHARS: 1000,  // 進階版 AI 回應字數上限
  FREE_DAILY:           3,    // 每日免費抽卡次數
  PAID_PER_READ:        1,    // 進階占卜消耗點數
  STREAK_REWARD:        1,    // 每連續 7 天看今日運勢送幾點，填 0 就不送
  COFFEE_PRICE:         50,   // 一杯咖啡價格（新台幣）
  LUNCH_PRICE:          150,  // 一頓午餐價格（新台幣）
  FREE_MAX_TOKENS:      900,  // 免費版 AI max_tokens
  PAID_MAX_TOKENS:      3500  // 進階版 AI max_tokens（reasoning 模型需要更大空間）
};

// ═══════════════════════════════════════════════════════
// 參數讀取
// ═══════════════════════════════════════════════════════

function getParameters() {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.PARAMS);
    const data  = sheet.getDataRange().getValues();
    const params = {};

    data.forEach(([key, value]) => {
      if (!key) return;
      if (key === 'FREE_MODELS' || key === 'PAID_MODELS') {
        params[key] = value ? String(value).split(',').map(m => m.trim()).filter(Boolean) : [];
      } else {
        params[key] = value;
      }
    });

    if (!params.FREE_MODELS?.length) {
      params.FREE_MODELS = DEFAULT_MODELS.slice();
    }

    // 合併所有預設值：Parameters 工作表有值就用工作表的，沒有就用預設值
    // 數值欄位強制轉為 Number，避免 Sheets 回傳字串造成比較錯誤
    const numericKeys = Object.keys(PARAM_DEFAULTS);
    numericKeys.forEach(k => {
      if (params[k] !== undefined && params[k] !== '') {
        params[k] = Number(params[k]);
      } else {
        params[k] = PARAM_DEFAULTS[k];
      }
    });

    return params;
  } catch (err) {
    Logger.log(`無法讀取參數：${err.message}`);
    return { FREE_MODELS: DEFAULT_MODELS.slice(), ...PARAM_DEFAULTS };
  }
}

// ═══════════════════════════════════════════════════════
// AI 代理人建立
// ═══════════════════════════════════════════════════════

function buildAIAgents(params) {
  const freeModels = params.FREE_MODELS || [];
  let agentCount = 0;

  for (let i = 1; i <= 10; i++) {
    if (params[`AI_AGENT_${i}_KEYWORD`] || params[`AI_AGENT_${i}_NAME`]) agentCount++;
    else break;
  }

  if (agentCount === 0) return getDefaultAgents(freeModels);

  const agents = {};
  for (let i = 1; i <= agentCount; i++) {
    const keyword     = params[`AI_AGENT_${i}_KEYWORD`]     || '';
    const name        = params[`AI_AGENT_${i}_NAME`]        || '';
    const personality = params[`AI_AGENT_${i}_PERSONALITY`] || `你是${name}，請用你的智慧解釋易經卦象。`;
    const emoji       = params[`AI_AGENT_${i}_EMOJI`]       || getDefaultEmoji(name);
    const portrait    = params[`AI_AGENT_${i}_PORTRAIT`]    || '';
    const intro       = params[`AI_AGENT_${i}_Intro`]       || '';

    if (name) {
      agents[`agent${i}`] = { name: shortName(name), fullName: name, model: freeModels[0], personality, emoji, portrait, intro, keyword };
    }
  }

  return agents;
}

/** 顯示用短名：「諸葛孔明 (Zhuge Liang) - 臥龍先生」→「諸葛孔明」、「Heliodora (赫莉奧朵拉)」→「赫莉奧朵拉」 */
function shortName(fullName) {
  const head  = String(fullName).split(' - ')[0].trim();
  const inner = (head.match(/[(（]([^)）]+)[)）]/) || [])[1] || '';
  if (/[\u4e00-\u9fff]/.test(inner)) return inner.trim();
  return head.replace(/\s*[(（][^)）]*[)）]/g, '').trim() || fullName;
}

function getDefaultEmoji(name) {
  if (!name) return '🔮';
  const map = {
    '赤鸞': '🔥', 'Sherlock': '🔍', '松雲': '🏔️', '空弦': '🪷',
    '諸葛亮': '⚡', 'Nostradamus': '🌟', 'Heliodora': '⭐', 'Astra': '✨'
  };
  return Object.entries(map).find(([k]) => name.includes(k))?.[1] ?? '🔮';
}

function getDefaultAgents(freeModels) {
  const defaults = [
    { name: '諸葛亮', personality: '你是諸葛亮，三國時期的智謀之士，善於預測和謀略。請用你的智慧和謀略思維來解釋易經卦象，語氣睿智而謙遜。', emoji: '⚡', portrait: '' },
    { name: '袁天罡', personality: '你是袁天罡，唐代著名的天文學家和占卜大師。請用你的占卜智慧和天文知識來解釋易經卦象，語氣神秘而準確。', emoji: '🔮', portrait: '' },
    { name: '劉伯溫', personality: '你是劉伯溫，明代開國功臣，精通易經和占卜。請用你的智慧和預知能力來解釋易經卦象，語氣深邃而有遠見。', emoji: '📜', portrait: '' },
    { name: '鬼谷子', personality: '你是鬼谷子，戰國時期的隱士和謀略家，精通奇門遁甲。請用你的謀略智慧來解釋易經卦象，語氣神秘而深刻。', emoji: '👻', portrait: '' },
    { name: '周文王', personality: '你是周文王，《易經》的創立者之一。請用你對易經的深刻理解來解釋卦象，語氣古雅而權威。', emoji: '👑', portrait: '' },
    { name: '老子',   personality: '你是老子，道家學派的創始人，深諳天道自然。請用道家的智慧來解釋易經卦象，語氣淡然而深刻。', emoji: '☯️', portrait: '' }
  ];

  const models = freeModels.length > 0 ? freeModels : DEFAULT_MODELS;
  const agents = {};

  defaults.forEach((agent, i) => {
    if (i < models.length) {
      agents[`agent${i + 1}`] = { ...agent, model: models[i] };
    }
  });

  return agents;
}

// ═══════════════════════════════════════════════════════
// 點數系統
// ═══════════════════════════════════════════════════════

/**
 * 取得用戶剩餘點數與今日免費次數
 */
function getUserPoints(userId, params) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.POINTS);
    if (!sheet) return { points: 0, freeTodayUsed: 0 };

    const data  = sheet.getDataRange().getValues();
    const today = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');

    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === userId) {
        const freeDate = data[i][3]
          ? Utilities.formatDate(new Date(data[i][3]), 'Asia/Taipei', 'yyyy-MM-dd')
          : '';
        return {
          points:       Number(data[i][1]) || 0,
          freeTodayUsed: freeDate === today ? (Number(data[i][2]) || 0) : 0,
          rowIndex:     i + 1
        };
      }
    }
    return { points: 0, freeTodayUsed: 0, rowIndex: null };
  } catch (err) {
    Logger.log(`getUserPoints 錯誤：${err.message}`);
    return { points: 0, freeTodayUsed: 0 };
  }
}

/**
 * 扣除點數（paid）或累計今日免費次數（free）
 * 使用 LockService 防止同一用戶同時送出兩個請求造成重複寫入
 */
function consumeUsage(userId, type, params) {
  const lock = LockService.getScriptLock();
  try {
    // 等待最多 5 秒取得鎖，防止並發重複寫入
    lock.waitLock(5000);

    const sheet = book().getSheetByName(SHEET_NAMES.POINTS);
    if (!sheet) return false;

    // 取得最新資料（鎖定後重新讀取，確保不使用過期快取）
    const { points, freeTodayUsed, rowIndex } = getUserPoints(userId, params);
    const today    = new Date();
    const todayStr = Utilities.formatDate(today, 'Asia/Taipei', 'yyyy-MM-dd');
    const freeLimit = params.FREE_DAILY || PARAM_DEFAULTS.FREE_DAILY;

    if (type === 'free') {
      // 再次確認今日額度（雙重保護）
      if (freeTodayUsed >= freeLimit) return false;

      if (rowIndex) {
        // 一次寫入兩格，減少 IO
        sheet.getRange(rowIndex, 3, 1, 2).setValues([[freeTodayUsed + 1, today]]);
      } else {
        // 欄位：userId | points | freeTodayUsed | freeDate
        sheet.appendRow([userId, 0, 1, today]);
      }
      logToSheet(userId, '', 'Usage-Free', '', '', '', '',
        `今日第 ${freeTodayUsed + 1} 次，剩餘 ${freeLimit - freeTodayUsed - 1} 次`, 'consumeUsage');
      return true;
    }

    if (type === 'paid') {
      const cost = params.PAID_PER_READ || PARAM_DEFAULTS.PAID_PER_READ;
      if (points < cost) return false;
      if (rowIndex) {
        sheet.getRange(rowIndex, 2).setValue(points - cost);
      }
      logToSheet(userId, '', 'Usage-Paid', '', '', '', '',
        `扣除 ${cost} 點，剩餘 ${points - cost} 點`, 'consumeUsage');
      return true;
    }

  } catch (err) {
    Logger.log(`consumeUsage 錯誤：${err.message}`);
    logToSheet(userId, '', 'consumeUsage Error', '', '', '', '', err.message, 'consumeUsage');
  } finally {
    lock.releaseLock();
  }
  return false;
}

/**
 * 儲值點數（LINE Pay 回調後呼叫）
 */
function addPoints(userId, amount) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.POINTS);
    if (!sheet) return false;

    const data = sheet.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === userId) {
        sheet.getRange(i + 1, 2).setValue(Number(data[i][1]) + amount);
        return true;
      }
    }
    sheet.appendRow([userId, amount, 0, '']);
    return true;
  } catch (err) {
    Logger.log(`addPoints 錯誤：${err.message}`);
    return false;
  }
}

// ═══════════════════════════════════════════════════════
// 用戶偏好
// ═══════════════════════════════════════════════════════

function getUserPreference(userId) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.USERS);
    const data  = sheet.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === userId) return data[i][1] || null;
    }
    return null;
  } catch (err) {
    Logger.log(`getUserPreference 錯誤：${err.message}`);
    return null;
  }
}

/** 模式存在 UserPreferences 的 H 欄：'fun' 是歡樂模式，空白是標準模式 */
function getUserMode(userId) {
  const row = book().getSheetByName(SHEET_NAMES.USERS).getDataRange().getValues().slice(1).find(r => r[0] === userId);
  return row && row[7] === 'fun' ? 'fun' : '';
}

function setUserMode(userId, mode) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.USERS);
    const index = sheet.getDataRange().getValues().findIndex((r, i) => i > 0 && r[0] === userId);
    if (index > 0) sheet.getRange(index + 1, 8).setValue(mode);
    else sheet.appendRow([userId, '', new Date(), '', '', '', '', mode]);
    return true;
  } catch (err) {
    logToSheet(userId, '', 'setUserMode Error', '', '', '', '', err.message, 'none');
    return false;
  }
}

function setUserPreference(userId, agentKey, displayName, pictureUrl, statusMessage) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.USERS);
    const data  = sheet.getDataRange().getValues();

    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === userId) {
        sheet.getRange(i + 1, 2).setValue(agentKey);
        sheet.getRange(i + 1, 3).setValue(new Date());
        return true;
      }
    }
    sheet.appendRow([userId, agentKey, new Date(), displayName, pictureUrl, statusMessage]);
    return true;
  } catch (err) {
    Logger.log(`setUserPreference 錯誤：${err.message}`);
    return false;
  }
}

// ═══════════════════════════════════════════════════════
// 旅程：今日運勢、連續天數、六十四卦圖鑑
// ═══════════════════════════════════════════════════════

// Journey 欄位：userId | 日期 | 連續天數 | 卦序 | 正逆位 | 解讀 | 模型 | 已收集卦序 | 待回饋日期 | 待回饋的卦
// 日期與清單前面加字母，避免試算表自動轉成日期或數字
const JOURNEY_HEADER = ['userId', 'fortuneDate', 'streak', 'cardNo', 'position', 'text', 'model', 'collected', 'askDay', 'askCard'];

function dayKey(offsetDays) {
  return 'D' + Utilities.formatDate(new Date(Date.now() + (offsetDays || 0) * 86400000), 'Asia/Taipei', 'yyyy-MM-dd');
}

function journeySheet() {
  let sheet = book().getSheetByName(SHEET_NAMES.JOURNEY);
  if (!sheet) {
    sheet = book().insertSheet(SHEET_NAMES.JOURNEY);
    sheet.appendRow(JOURNEY_HEADER);
  }
  return sheet;
}

function getJourney(userId) {
  const empty = { day: '', streak: 0, cardNo: 0, position: '', text: '', model: '', collected: [], askDay: '', askCard: '' };
  try {
    const row = journeySheet().getDataRange().getValues().slice(1).find(r => r[0] === userId);
    if (!row) return empty;
    return { day: row[1], streak: Number(row[2]) || 0, cardNo: Number(row[3]) || 0, position: row[4], text: String(row[5] || ''),
      model: row[6], collected: (String(row[7] || '').match(/\d+/g) || []).map(Number), askDay: row[8] || '', askCard: row[9] || '' };
  } catch (err) {
    logToSheet(userId, '', 'Journey Error', '', '', '', '', err.message, 'none');
    return empty;
  }
}

function saveJourney(userId, change) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(5000);
    const j = Object.assign(getJourney(userId), change);
    const row = [userId, j.day, j.streak, j.cardNo, j.position, safeCell(j.text), safeCell(j.model), 'C' + j.collected.join(','), j.askDay, j.askCard];
    const sheet = journeySheet();
    const index = sheet.getDataRange().getValues().findIndex((r, i) => i > 0 && r[0] === userId);
    if (index > 0) sheet.getRange(index + 1, 1, 1, row.length).setValues([row]);
    else sheet.appendRow(row);
    sheet.getRange(1, 1, 1, JOURNEY_HEADER.length).setValues([JOURNEY_HEADER]);
    return true;
  } catch (err) {
    logToSheet(userId, '', 'Journey Error', '', '', '', '', err.message, 'none');
    return false;
  } finally {
    lock.releaseLock();
  }
}

/** 加入這張卦後的圖鑑 */
function withCard(collected, no) {
  const n = Number(no);
  return !n || collected.includes(n) ? collected : collected.concat(n).sort((a, b) => a - b);
}

// ═══════════════════════════════════════════════════════
// 主要 Webhook 處理
// ═══════════════════════════════════════════════════════

function doPost(e) {
  try {
    const events = JSON.parse(e.postData.contents).events || [];
    if (events.length === 0) return okResponse();   // LINE 後台的 Verify 會送空事件

    const params = getParameters();
    const agents = buildAIAgents(params);

    events.forEach(event => {
      try {
        handleEvent(event, agents, params);
      } catch (err) {
        logToSheet('System', '', 'Event Error', '', '', '', '', err.stack || err.message, 'none');
        if (event.replyToken) {
          callLine('reply', { replyToken: event.replyToken,
            messages: [{ type: 'text', text: '召喚師殿堂暫時休息中，請稍後再試 🙏' }] }, params);
        }
      }
    });
  } catch (err) {
    logToSheet('System', '', 'doPost Error', '', '', '', '', err.message, 'none');
  } finally {
    flushLogs();
  }
  return okResponse();
}

/** 用瀏覽器開網址可確認目前上線的版本 */
function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ status: 'OK', bot: '易靈子', version: BOT_VERSION, codename: releaseName(RELEASES[0]) }))
                       .setMimeType(ContentService.MimeType.JSON);
}

function handleEvent(event, agents, params) {
  const source = event.source || {};
  const ctx = {
    replyToken: event.replyToken,
    userId:     source.userId || '',
    groupId:    source.groupId || source.roomId || ''
  };
  ctx.chatId = ctx.groupId || ctx.userId;
  if (isRepeatEvent(event.webhookEventId)) return;

  if (event.type === 'follow') {
    send(ctx, [withQuickReply(generateHelpMessage(params, true))], '', '歡迎', params);
    return;
  }
  if (event.type !== 'message' || !event.message || event.message.type !== 'text' || !ctx.userId) return;

  const text = event.message.text.trim();
  const cmd  = parseCommand(text, !!ctx.groupId);

  // 群組裡只回應指令，不插話
  if (ctx.groupId && !cmd) return;

  // 求助訊號優先，不抽卡，也不記錄內容
  if (isCrisis(text)) {
    send(ctx, [generateCareMessage()], '（未記錄內容）', '關懷', params);
    return;
  }

  if (!cmd) {
    send(ctx, [withQuickReply(generateGuideMessage(text, agents, getUserPreference(ctx.userId)))],
         text, '引導', params);
    return;
  }

  switch (cmd.name) {
    case '選擇': {
      const key = findAgentKey(cmd.arg, agents);
      if (key) {
        setUserPreference(ctx.userId, key, '', '', '');
        send(ctx, [withQuickReply(generateAgentConfirmMessage(agents[key], params))], text, '召喚確認', params);
        return;
      }
      send(ctx, [generateAgentSelectionMessage(agents)], text, '召喚設定', params);
      return;
    }
    case '召喚':
      send(ctx, [generateAgentSelectionMessage(agents)], text, '召喚設定', params);
      return;
    case '點數': {
      const { points, freeTodayUsed } = getUserPoints(ctx.userId, params);
      send(ctx, [generatePointsFlexMessage(points, Math.max(0, params.FREE_DAILY - freeTodayUsed), params)],
           text, '點數', params);
      return;
    }
    case '紀錄':
      send(ctx, [withQuickReply(generateHistoryMessage(ctx))], text, '紀錄', params);
      return;
    case '歡樂模式':
    case '標準模式': {
      const saved = setUserMode(ctx.userId, cmd.name === '歡樂模式' ? 'fun' : '');
      send(ctx, [saved ? generateModeMessage(ctx, params, true)
                       : { type: 'text', text: '模式沒有切換成功，請稍後再試。' }], text, '模式', params);
      return;
    }
    case '模式':
      send(ctx, [generateModeMessage(ctx, params, false)], text, '模式', params);
      return;
    case '版本':
      send(ctx, [generateVersionMessage()], text, '版本', params);
      return;
    case '合卦':
      handlePair(ctx, text, cmd.arg, agents, params);
      return;
    case '回饋':
      send(ctx, [withQuickReply(generateRatingMessage(ctx, cmd.arg))], text, '回饋', params);
      return;
    case '聊聊':
      send(ctx, [generateChatMessage(ctx, cmd.arg, params)], text, '聊聊', params);
      return;
    case '說明':
      send(ctx, [withQuickReply(generateHelpMessage(params, false))], text, '說明', params);
      return;
    case '進階':
      handleDivination(ctx, text, cmd.arg, 'paid', agents, params);
      return;
    case '圖鑑':
      send(ctx, [withQuickReply(generateAlbumMessage(getJourney(ctx.userId)))], text, '圖鑑', params);
      return;
    case '抽卡':
      if (cmd.arg) handleDivination(ctx, text, cmd.arg, 'free', agents, params);
      else handleFortune(ctx, text, agents, params);
      return;
  }
}

// 指令別名 → 統一名稱
const COMMANDS = {
  '召喚': '召喚', '設定': '召喚', '選擇': '選擇',
  '抽卡': '抽卡', '今日運勢': '抽卡', '運勢': '抽卡', '圖鑑': '圖鑑', '進階占卜': '進階', '進階': '進階',
  '點數': '點數', '捐獻': '點數', '付費': '點數', '儲值': '點數',
  '歡樂模式': '歡樂模式', '歡樂': '歡樂模式', '標準模式': '標準模式', '標準': '標準模式', '模式': '模式',
  '聊聊': '聊聊', '合卦': '合卦', '回饋': '回饋',
  '版本': '版本', '更新紀錄': '版本', 'version': '版本',
  '紀錄': '紀錄', '記錄': '紀錄', '說明': '說明', '幫助': '說明', 'help': '說明'
};

/**
 * 解析開頭的指令。有斜線時後面可直接接問題；私訊可省略斜線，但要用空白隔開。
 * 只看開頭，問題裡提到「抽卡」或智者名字不會誤觸。
 */
function parseCommand(text, isGroup) {
  const names = Object.keys(COMMANDS).join('|');
  const m = text.match(new RegExp('^[/／]\\s*(' + names + ')[\\s:：，,]*([\\s\\S]*)$', 'i'))
    || (!isGroup && text.match(new RegExp('^(' + names + ')(?:$|[\\s:：，,]+([\\s\\S]*)$)', 'i')));
  if (!m) return null;
  return { name: COMMANDS[m[1].toLowerCase()], arg: (m[2] || '').trim() };
}

function findAgentKey(arg, agents) {
  const q = String(arg || '').toLowerCase();
  if (q.length < 2) return null;
  return Object.keys(agents).find(k =>
    k === q || q.includes(agents[k].name.toLowerCase()) ||
    String(agents[k].fullName || agents[k].name).toLowerCase().includes(q)) || null;
}

/** LINE 可能重送同一事件，10 分鐘內只處理一次 */
function isRepeatEvent(id) {
  if (!id) return false;
  const cache = CacheService.getScriptCache();
  if (cache.get('ev_' + id)) return true;
  cache.put('ev_' + id, '1', 600);
  return false;
}

function isCrisis(text) {
  return /自殺|想死|不想活|活不下去|輕生|結束生命|自殘|傷害自己/.test(text);
}

// ═══════════════════════════════════════════════════════
// 占卜流程
// ═══════════════════════════════════════════════════════

/**
 * 抽卡流程。mode：'free' 簡短解讀、'paid' 完整解讀。
 * 順序固定為「AI 解讀 → 送達 → 扣次數或點數」，前兩步任一失敗就不扣。
 */
function handleDivination(ctx, userMessage, rawQuestion, mode, agents, params) {
  const isPaid = mode === 'paid';
  const agent  = agents[getUserPreference(ctx.userId)];
  if (!agent) {
    send(ctx, [withQuickReply(makeSummonPrompt())], userMessage, '提示召喚', params);
    return;
  }

  const question = rawQuestion.substring(0, MAX_QUESTION_CHARS);
  if (!question) {
    send(ctx, [{
      type: 'text',
      text: '🌟 進階占卜會給你六段完整解讀：卦象全貌、你的處境、行動三步、兩種走法、要避開的，還有一段話給你。\n\n請輸入：「/進階 你的問題」\n例如：/進階 我是否應該換工作？'
    }], userMessage, '引導', params);
    return;
  }

  // 額度檢查：抽卡先用免費次數，用完才扣點
  const { points, freeTodayUsed } = getUserPoints(ctx.userId, params);
  const freeLeft = Math.max(0, params.FREE_DAILY - freeTodayUsed);
  const cost     = params.PAID_PER_READ;
  const useFree  = !isPaid && freeLeft > 0;
  if (!useFree && points < cost) {
    send(ctx, [isPaid ? generatePointsFlexMessage(points, freeLeft, params) : generateUpgradeHint(agent, params)],
         userMessage, '點數不足', params);
    return;
  }

  showLoading(ctx, params);
  const card = drawCard(params);
  const isFun = getUserMode(ctx.userId) === 'fun';
  const ai   = getAIInterpretation(question, card, agent, mode, params, isFun);
  const footnote = (isFun ? '😄 歡樂模式' : '🔮 標準模式') + (ai.ok ? '・' + modelLabel(ai.model) : '') +
    `\nv${BOT_VERSION} ${releaseName(RELEASES[0])}`;
  const text = ai.ok ? ai.text : fallbackInterpretation(agent, card.卦義, isPaid);

  const journey   = getJourney(ctx.userId);
  const collected = ai.ok ? withCard(journey.collected, card.序號) : journey.collected;
  const badges    = albumBadges(journey.collected, collected);
  const templates = getFlexTemplates();
  const flex = renderFlexCardWithInterpretation(isPaid ? 'paid_luxe' : 'card_luxe', card, question, agent, text, templates, footnote, badges);
  // 只在一對一、解讀成功時邀請，避免在群組公開個人心事
  if (flex && ai.ok && !ctx.groupId && chatBotId(params)) addChatButton(flex.contents, card);
  const plain = [{
    type: 'text',
    text: `${agent.emoji} ${agent.name}\n第 ${card.序號} 卦 ${card.卦名}（${card.正逆位}）\n${card.卦義}\n\n${text}\n\n${footnote}`
  }];

  const remaining = useFree ? freeLeft - 1 : points - cost;
  const messages  = flex ? [flex] : plain;
  if (ai.ok && !isPaid && remaining <= 0) messages.push(generateUpgradeHint(agent, params));
  withQuickReply(messages[messages.length - 1]);

  const delivered = send(ctx, messages, userMessage, '解卦', params, plain);
  const charged   = ai.ok && delivered && consumeUsage(ctx.userId, useFree ? 'free' : 'paid', params);

  if (ai.ok && delivered && collected.length > journey.collected.length) saveJourney(ctx.userId, { collected });

  logToSheet(ctx.userId, ctx.groupId, isPaid ? '抽卡-進階' : '抽卡-免費', question, isPaid ? '進階' : '抽卡',
    card.卦名, card.正逆位,
    `${charged ? (useFree ? '免費次數' : '點數') + '已扣，剩 ' + remaining : '未扣'} | ` +
    `解讀:${ai.ok ? '成功' : '失敗'} 送達:${delivered ? '成功' : '失敗'} | ${text.substring(0, 150)}`, ai.model);
}

/**
 * 今日運勢：每人每天一張，不扣次數。當天再問會看到同一張，也不再呼叫 AI。
 * 還沒選智者也能看，先由第一位智者解讀。
 */
function handleFortune(ctx, userMessage, agents, params) {
  const agent   = agents[getUserPreference(ctx.userId)] || agents[Object.keys(agents)[0]];
  const journey = getJourney(ctx.userId);
  const today   = dayKey();
  const again   = journey.day === today && !!journey.text;
  const isFun   = getUserMode(ctx.userId) === 'fun';

  if (!again) showLoading(ctx, params);
  const card = again ? drawCard(params, journey.cardNo, journey.position) : drawCard(params);
  const ai   = again ? { ok: true, text: journey.text, model: journey.model }
                     : getAIInterpretation('今日運勢', card, agent, 'fortune', params, isFun);
  const text = ai.ok ? ai.text : `${agent.name} 這次沒有回應，先把今天的卦義留給你：\n${card.卦義}\n\n稍後可以再看一次。`;

  const streak    = again ? journey.streak : journey.day === dayKey(-1) ? journey.streak + 1 : 1;
  const collected = ai.ok ? withCard(journey.collected, card.序號) : journey.collected;
  const reward    = ai.ok && !again && streak % 7 === 0 ? params.STREAK_REWARD : 0;
  const badges    = (ai.ok ? [`🔥 連續 ${streak} 天`] : []).concat(albumBadges(journey.collected, collected));
  const footnote  = (isFun ? '😄 歡樂模式' : '🔮 標準模式') + (ai.ok ? '・' + modelLabel(ai.model) : '') +
    `\nv${BOT_VERSION} ${releaseName(RELEASES[0])}`;
  const untilGift = 7 - streak % 7;
  const note = !ai.ok ? '' : reward > 0 ? `🎁 連續 ${streak} 天，送你 ${reward} 點進階點數！`
    : params.STREAK_REWARD > 0 ? `再連續 ${untilGift} 天，送你 ${params.STREAK_REWARD} 點進階點數。` : '明天再來看新的一張。';

  const flex = renderFlexCardWithInterpretation('fortune_luxe', card, '今日運勢', agent, text, getFlexTemplates(),
    (note ? note + '\n' : '') + footnote, badges, luckyRow(today + ctx.userId));
  if (flex && ai.ok && !ctx.groupId && chatBotId(params)) addChatButton(flex.contents, card);
  const plain = [{ type: 'text',
    text: `🌅 今日運勢\n第 ${card.序號} 卦 ${card.卦名}（${card.正逆位}）\n${card.卦義}\n\n${text}\n\n${note}\n${footnote}` }];
  let messages = flex ? [flex] : plain;
  withQuickReply(messages[0]);

  // 昨天有看運勢，才在今天問準不準（只在一對一）
  const askCard = ai.ok && !again && !ctx.groupId && journey.day === dayKey(-1) && journey.cardNo
    ? drawCard(params, journey.cardNo, journey.position).卦名 + ' ' + journey.position : '';
  if (askCard) {
    const ask = generateAskMessage(askCard);
    messages = messages.concat(ask);
    plain.push(ask);
  }

  const delivered = send(ctx, messages, userMessage, '解卦', params, plain);
  if (ai.ok && delivered && !again) {
    const saved = saveJourney(ctx.userId, { day: today, streak, cardNo: card.序號, position: card.正逆位, text, model: ai.model, collected,
      askDay: askCard ? journey.day : '', askCard });
    if (saved && reward > 0) addPoints(ctx.userId, reward);
  }
  logToSheet(ctx.userId, ctx.groupId, '抽卡-運勢', '今日運勢', '運勢', card.卦名, card.正逆位,
    `連續 ${streak} 天${again ? '（重看）' : ''}${reward ? '，送 ' + reward + ' 點' : ''} | 解讀:${ai.ok ? '成功' : '失敗'} 送達:${delivered ? '成功' : '失敗'}`, ai.model);
}


// ═══════════════════════════════════════════════════════
// 昨日運勢準度
// ═══════════════════════════════════════════════════════

const RATINGS = ['很準', '有點準', '不準'];

/** 分頁不存在就建立，第一列是欄名 */
function dataSheet(name, header) {
  let sheet = book().getSheetByName(name);
  if (!sheet) {
    sheet = book().insertSheet(name);
    sheet.appendRow(header);
  }
  return sheet;
}

function generateAskMessage(card) {
  const message = withQuickReply({ type: 'text', text: `🕰️ 昨天的運勢是「${card}」。回頭看，準嗎？` });
  message.quickReply.items = RATINGS.map(r => ({ type: 'action', action: { type: 'message', label: r, text: `/回饋 ${r}` } }))
    .concat(message.quickReply.items);
  return message;
}

function generateRatingMessage(ctx, arg) {
  if (ctx.groupId) return { type: 'text', text: '準度回饋只在一對一聊天記錄。' };
  const rating = String(arg || '').trim();
  const journey = getJourney(ctx.userId);
  if (!RATINGS.includes(rating) || !journey.askDay) {
    return { type: 'text', text: '目前沒有等你回饋的卦。連續兩天看今日運勢，第二天就會問你前一天準不準。' };
  }
  dataSheet(SHEET_NAMES.RATINGS, ['time', 'userId', 'fortuneDate', 'card', 'rating'])
    .appendRow([new Date(), ctx.userId, journey.askDay, journey.askCard, rating]);
  saveJourney(ctx.userId, { askDay: '', askCard: '' });
  return { type: 'text', text: `記下了：「${journey.askCard}」${rating}。\n\n${accuracySummary(ctx.userId)}` };
}

function accuracySummary(userId) {
  const sheet = book().getSheetByName(SHEET_NAMES.RATINGS);
  if (!sheet) return '';
  const mine = sheet.getDataRange().getValues().slice(1).filter(r => r[1] === userId);
  if (!mine.length) return '';
  return `🎯 運勢準度（共 ${mine.length} 次）\n` + RATINGS.map(k => `${k} ${mine.filter(r => r[4] === k).length}`).join('　');
}

// ═══════════════════════════════════════════════════════
// 雙人合卦
// ═══════════════════════════════════════════════════════

// Pairs 欄位：代碼 | 日期 | 發起人 | 發起人的卦 | 主題 | 朋友 | 朋友的卦 | 解讀 | 模型
const PAIR_HEADER = ['code', 'day', 'hostId', 'hostCard', 'topic', 'guestId', 'guestCard', 'text', 'model'];
const PAIR_DAYS = 3;          // 邀請幾天內有效
const PAIR_TOPIC_CHARS = 60;

function findPair(code) {
  const sheet = dataSheet(SHEET_NAMES.PAIRS, PAIR_HEADER);
  const data = sheet.getDataRange().getValues();
  const index = data.findIndex((r, i) => i > 0 && r[0] === 'P' + code);
  if (index < 0) return null;
  const row = data[index];
  return { sheet, rowIndex: index + 1, day: row[1], hostId: row[2], hostCard: String(row[3]), topic: String(row[4] || ''),
    guestId: row[5] || '', guestCard: String(row[6] || ''), text: String(row[7] || ''), model: row[8] || '' };
}

/** 卡片存成「卦序 正逆位」，要顯示時再取回整張卡 */
function savedCard(params, value) {
  const [no, position] = value.split(' ');
  return drawCard(params, Number(no), position);
}

/** 機器人自己的 LINE ID（@ 開頭），用來組邀請連結 */
function ownBotId(params) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('botId');
  if (hit) return hit;
  try {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/info',
      { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + params.LINE_CHANNEL_ACCESS_TOKEN } });
    const id = JSON.parse(res.getContentText()).basicId || '';
    if (id) cache.put('botId', id, 21600);
    return id;
  } catch (err) {
    logToSheet('System', '', 'LINE Error', '', 'info', '', '', err.message, 'LINE API');
    return '';
  }
}

function handlePair(ctx, userMessage, arg, agents, params) {
  if (ctx.groupId) {
    send(ctx, [{ type: 'text', text: '合卦請私訊我「/合卦」，再把邀請傳給朋友。' }], userMessage, '合卦', params);
    return;
  }
  const code = (String(arg).match(/^[#＃]\s*([A-Za-z0-9]{6})$/) || [])[1];
  if (code) joinPair(ctx, userMessage, code.toUpperCase(), agents, params);
  else createPair(ctx, userMessage, String(arg).replace(/\s+/g, ' ').trim().substring(0, PAIR_TOPIC_CHARS), agents, params);
}

/** 發起：抽自己的一張，算一次抽卡（免費次數用完才扣點） */
function createPair(ctx, userMessage, topic, agents, params) {
  const agent = agents[getUserPreference(ctx.userId)] || agents[Object.keys(agents)[0]];
  const { points, freeTodayUsed } = getUserPoints(ctx.userId, params);
  const useFree = freeTodayUsed < params.FREE_DAILY;
  if (!useFree && points < params.PAID_PER_READ) {
    send(ctx, [generateUpgradeHint(agent, params)], userMessage, '點數不足', params);
    return;
  }
  const botId = ownBotId(params);
  if (!botId) {
    send(ctx, [{ type: 'text', text: '合卦暫時開不起來，請稍後再試。' }], userMessage, '合卦', params);
    return;
  }

  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 6 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (findPair(code));

  const card = drawCard(params);
  dataSheet(SHEET_NAMES.PAIRS, PAIR_HEADER)
    .appendRow(['P' + code, dayKey(), ctx.userId, `${card.序號} ${card.正逆位}`, safeCell(topic), '', '', '', '']);
  const delivered = send(ctx, [withQuickReply(generateInviteMessage(card, code, topic, botId))], userMessage, '解卦', params,
    [{ type: 'text', text: `合卦邀請已建立。請朋友加我好友 ${botId}，再傳「/合卦 #${code}」。\n你抽到 ${card.卦名}（${card.正逆位}）` }]);
  if (delivered) {
    consumeUsage(ctx.userId, useFree ? 'free' : 'paid', params);
    saveJourney(ctx.userId, { collected: withCard(getJourney(ctx.userId).collected, card.序號) });
  }
  logToSheet(ctx.userId, '', '合卦-發起', topic, '合卦', card.卦名, card.正逆位, delivered ? '送達' : '送出失敗', 'none');
}

/** 朋友加入：抽第二張並合看。發起人再輸入同一個代碼就能看結果，不耗推播 */
function joinPair(ctx, userMessage, code, agents, params) {
  const say = text => send(ctx, [withQuickReply({ type: 'text', text })], userMessage, '合卦', params);
  const lock = LockService.getScriptLock();
  let pair, isHost;
  // 先佔住朋友的位置，避免兩個人同時加入
  try {
    lock.waitLock(5000);
    pair = findPair(code);
    isHost = !!pair && pair.hostId === ctx.userId;
    const open = pair && Array.from({ length: PAIR_DAYS }, (_, i) => dayKey(-i)).includes(pair.day);
    if (pair && !isHost && !pair.guestId && open) {
      pair.sheet.getRange(pair.rowIndex, 6).setValue(ctx.userId);
      SpreadsheetApp.flush();   // 放開鎖之前先寫進去，下一個人才讀得到
    }
    else if (pair && !pair.text && !open) pair = null;
  } finally {
    lock.releaseLock();
  }

  if (!pair) return say('找不到這個合卦，或已經超過三天。輸入「/合卦」可以重新發起。');
  if (!isHost && pair.guestId && pair.guestId !== ctx.userId) return say('這個合卦已經有另一位朋友加入了。輸入「/合卦」發起你自己的。');
  const hostCard = savedCard(params, pair.hostCard);
  const agent = agents[getUserPreference(pair.hostId)] || agents[Object.keys(agents)[0]];
  if (pair.text) {
    return void send(ctx, pairMessages(agent, hostCard, savedCard(params, pair.guestCard), pair.topic, pair.text, pair.model, isHost),
      userMessage, '解卦', params);
  }
  if (isHost) return say(`還在等朋友抽卡。朋友傳「/合卦 #${code}」之後，你再傳一次就看得到結果。`);
  if (pair.guestId) return say('解讀正在準備中，請過一分鐘再傳一次。');

  showLoading(ctx, params);
  const card = drawCard(params);
  const ai = getAIInterpretation(pair.topic, hostCard, agent, 'pair', params, getUserMode(ctx.userId) === 'fun', card);
  if (!ai.ok) {
    pair.sheet.getRange(pair.rowIndex, 6).setValue('');
    return say(`${agent.name} 這次沒有回應，請稍後再傳一次「/合卦 #${code}」。`);
  }
  pair.sheet.getRange(pair.rowIndex, 7, 1, 3).setValues([[`${card.序號} ${card.正逆位}`, safeCell(ai.text), ai.model]]);
  const messages = pairMessages(agent, hostCard, card, pair.topic, ai.text, ai.model, false);
  const delivered = send(ctx, messages, userMessage, '解卦', params,
    [{ type: 'text', text: `🤝 合卦\n${hostCard.卦名}（${hostCard.正逆位}）× ${card.卦名}（${card.正逆位}）\n\n${ai.text}` }]);
  if (delivered) saveJourney(ctx.userId, { collected: withCard(getJourney(ctx.userId).collected, card.序號) });
  logToSheet(ctx.userId, '', '合卦-加入', pair.topic, '合卦', card.卦名, card.正逆位, delivered ? '送達' : '送出失敗', ai.model);
}

function generateInviteMessage(card, code, topic, botId) {
  const t = THEMES.card_luxe;
  const command = `/合卦 #${code}`;
  const invite = `我在易靈子抽了一張卦，想跟你合看。\n① 加好友：https://line.me/R/ti/p/${encodeURIComponent(botId)}\n② 傳這句話給它：${command}`;
  const line = (text, extra) => Object.assign({ type: 'text', text, wrap: true, size: 'sm', color: t.text, margin: 'md' }, extra);
  const button = (label, action) => ({ type: 'button', style: 'primary', color: '#8A6D3B', height: 'sm', action: Object.assign({ label }, action) });
  return {
    type: 'flex', altText: `合卦邀請：你抽到 ${card.卦名}（${card.正逆位}）`,
    contents: {
      type: 'bubble',
      styles: { body: { backgroundColor: t.top }, footer: { backgroundColor: t.bottom } },
      hero: { type: 'image', url: card.圖片URL, size: 'full', aspectMode: 'cover', aspectRatio: '3:4' },
      body: { type: 'box', layout: 'vertical', contents: [
        line(`你抽到 ${card.卦名}（${card.正逆位}）`, { size: 'lg', weight: 'bold', color: t.gold }),
        line('把邀請傳給一位朋友，對方抽卡後，兩張會合起來解讀。三天內有效。'),
        ...(topic ? [line(`一起問：${topic}\n（朋友看得到這句）`)] : []),
        line(`代碼 #${code}`, { color: t.dim })
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [
        button('傳給朋友', { type: 'uri', uri: 'https://line.me/R/share?text=' + encodeURIComponent(invite) }),
        button('看結果', { type: 'message', text: command })
      ] }
    }
  };
}

function pairMessages(agent, hostCard, guestCard, topic, text, model, isHost) {
  const t = THEMES.card_luxe;
  const side = (who, card) => ({ type: 'box', layout: 'vertical', flex: 1, spacing: 'sm', contents: [
    { type: 'image', url: card.圖片URL, size: 'full', aspectMode: 'cover', aspectRatio: '3:4' },
    { type: 'text', text: who, size: 'xxs', color: t.dim, align: 'center' },
    { type: 'text', text: `${card.卦名}（${card.正逆位}）`, size: 'sm', weight: 'bold', color: t.gold, align: 'center' }] });
  return [withQuickReply({
    type: 'flex', altText: `合卦結果：${hostCard.卦名} × ${guestCard.卦名}`,
    contents: { type: 'bubble', size: 'mega', body: { type: 'box', layout: 'vertical', paddingAll: '20px',
      background: { type: 'linearGradient', angle: '180deg', startColor: t.top, endColor: t.bottom },
      contents: [
        { type: 'text', text: '雙人合卦', size: 'xl', weight: 'bold', color: t.gold, align: 'center' },
        ...(topic ? [{ type: 'text', text: topic, size: 'xs', color: t.text, align: 'center', wrap: true, margin: 'sm' }] : []),
        { type: 'box', layout: 'horizontal', spacing: 'md', margin: 'lg',
          contents: [side(isHost ? '你' : '朋友', hostCard), side(isHost ? '朋友' : '你', guestCard)] },
        ...interpretationBlocks(text, t),
        { type: 'text', text: `${agent.emoji} ${agent.name}・${modelLabel(model)}\nv${BOT_VERSION} ${releaseName(RELEASES[0])}`,
          size: 'xxs', color: t.dim, align: 'center', wrap: true, margin: 'lg' }
      ] } }
  })];
}

// ═══════════════════════════════════════════════════════
// AI 解讀
// ═══════════════════════════════════════════════════════

/**
 * 取得 AI 解讀。回傳 { ok, text, model }。
 * 依序嘗試各模型：忙線、下架、空白回答或非中文回答都換下一個。
 */
function getAIInterpretation(question, card, agent, mode, params, isFun, friendCard) {
  const isPaid = mode === 'paid';

  const freePrompt = `
使用者問題：${question}
卦象：${card.卦名}（${card.正逆位}） 靈獸：${card.靈獸} 象徵：${card.象徵}
卦義：${card.卦義}

你是【${agent.fullName || agent.name}】，${agent.personality}

請用台灣慣用的繁體中文，以角色口吻解卦，嚴格限制 ${params.FREE_REPLY_MAX_CHARS} 字以內。
結構：①卦象核心一句話 ②一個行動提示 ③暗示進階占卜可獲得完整方向指引
禁用 Markdown，可加 emoji，勿透露字數限制。
只輸出解卦內容，不要說明思考過程。涉及健康、法律或投資時，提醒對方請教專業人士，不要斷言結果。
`;

  const paidPrompt = `
使用者問題：${question}
卦象：${card.卦名}（${card.正逆位}） 靈獸：${card.靈獸} 象徵：${card.象徵}
卦義：${card.卦義}

你是【${agent.fullName || agent.name}】，${agent.personality}

請用台灣慣用的繁體中文，以角色口吻寫一份完整的進階解讀。對方付了點數，要讓他覺得問題被認真看過。
全文 ${Math.round(params.PAID_REPLY_MAX_CHARS * 0.75)} 到 ${params.PAID_REPLY_MAX_CHARS} 字，六段都要寫滿，不要用空話湊字數。

依序寫六段，每段第一行只放小標題（照抄下列 emoji 與標題），內容從下一行開始：
🔮 卦象全貌
這一卦在說什麼，${card.正逆位}代表哪一面，和靈獸${card.靈獸}的意象怎麼呼應。講出和這個問題的關係。
🪞 你現在的處境
從問題推想對方卡在哪裡、心裡在拉扯什麼。用「可能」「也許」，不要假裝知道他沒說的事。
🧭 行動三步
分「今天」「這週」「這個月」三行，每行一件做得到的具體小事，要扣住他的問題。
🔀 兩種走法
比較往前走和先等等，各寫一個好處、一個代價，並說出什麼訊號出現時適合換另一條路。
⚠️ 要避開的
兩個此時容易犯的錯，各說明為什麼。
🌱 給你的話
以角色身分給一段溫暖的鼓勵，最後留一個值得他自己想的問題。

禁用 Markdown，語氣保持角色人設，勿透露字數限制。引用卦辭或爻辭時要確定原文，不確定就用白話說，不要自己編古文。
只輸出解卦內容，不要說明思考過程。涉及健康、法律或投資時，提醒對方請教專業人士，不要斷言結果。
`;

  const fortunePrompt = `
今天是 ${Utilities.formatDate(new Date(), 'Asia/Taipei', 'M 月 d 日')}，請用這張卦為對方解讀今天一天的運勢。
卦象：${card.卦名}（${card.正逆位}） 靈獸：${card.靈獸} 象徵：${card.象徵}
卦義：${card.卦義}

你是【${agent.fullName || agent.name}】，${agent.personality}

請用台灣慣用的繁體中文，以角色口吻解讀，嚴格限制 ${params.FREE_REPLY_MAX_CHARS + 30} 字以內。
必須包含三段（用換行分隔，每段以下列小標題開頭）：
🔮 今日基調：一句話
🧭 適合做的事：一個具體的小行動
🌱 留意：一個溫和的提醒，不要嚇人
禁用 Markdown，勿透露字數限制。
只輸出解讀內容，不要說明思考過程。不預言疾病、災禍或投資結果。
`;

  const pairPrompt = friendCard ? `
兩個朋友各抽了一張卦，請把兩張合起來看。${question ? '他們想一起問：' + question : '沒有指定問題，請看兩人最近的相處與互相照應。'}
甲（發起人）：${card.卦名}（${card.正逆位}） 靈獸：${card.靈獸} 卦義：${card.卦義}
乙（朋友）：${friendCard.卦名}（${friendCard.正逆位}） 靈獸：${friendCard.靈獸} 卦義：${friendCard.卦義}

你是【${agent.fullName || agent.name}】，${agent.personality}

請用台灣慣用的繁體中文，以角色口吻解讀，全文 200 到 350 字。
依序寫四段，每段第一行只放小標題（照抄），內容從下一行開始：
🤝 合起來看
🅰️ 發起人這一面
🅱️ 朋友這一面
🧭 一起做一件事
禁用 Markdown，勿透露字數限制。不要猜測兩人的關係，不要下「適不適合、會不會分開」這類斷言。
只輸出解讀內容，不要說明思考過程。涉及健康、法律或投資時，提醒對方請教專業人士。
` : '';

  // 歡樂模式只用 FREE_MODELS；標準模式有 Gemini 金鑰時優先用 Gemini，失敗才退回免費模型
  const models  = (params.GEMINI_API_KEY && !isFun ? [params.GEMINI_MODEL || 'gemini-3.1-flash-lite'] : [])
    .concat(agent.model, params.FREE_MODELS).filter((m, i, all) => m && all.indexOf(m) === i);
  const started = Date.now();

  for (let round = 0; round < AI_ROUNDS; round++) {
    if (round > 0) Utilities.sleep(1500);
    for (const model of models) {
      if (Date.now() - started > AI_TIME_BUDGET_MS) return { ok: false, text: '', model };
      const result = askModel(model, agent.personality, mode === 'pair' ? pairPrompt : mode === 'fortune' ? fortunePrompt : isPaid ? paidPrompt : freePrompt,
        isPaid || mode === 'pair' ? params.PAID_MAX_TOKENS : params.FREE_MAX_TOKENS, isPaid ? 0.75 : 0.85, params);
      logToSheet('System', '', result.text ? 'AI OK' : 'AI Retry', question, '', card.卦名, card.正逆位,
        `${Math.round((Date.now() - started) / 1000)} 秒 | ${result.detail}`, result.model);
      if (result.text) return { ok: true, text: result.text, model: result.model };
      if (result.fatal) return { ok: false, text: '', model };
    }
  }
  return { ok: false, text: '', model: models.join(',') };
}

/** 呼叫一次模型。fatal 表示金鑰或額度問題，換模型也沒用 */
function askModel(model, systemPrompt, userPrompt, maxTokens, temperature, params) {
  try {
    // Parameters 有填 GEMINI_API_KEY 時，gemini- 開頭的模型直接走 Google，不經 OpenRouter
    const isGemini = /^gemini-/.test(model);
    const url = isGemini
      ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
      : 'https://openrouter.ai/api/v1/chat/completions';
    const payload = {
      model, temperature, max_tokens: maxTokens,
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }]
    };
    if (!isGemini) payload.reasoning = { enabled: false };   // 不要先長篇思考，速度快也不會外露
    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      headers: { 'Authorization': `Bearer ${isGemini ? params.GEMINI_API_KEY : params.OPENROUTER_API_KEY}` },
      payload: JSON.stringify(payload)
    });
    const code = res.getResponseCode();
    const body = JSON.parse(res.getContentText());
    const used = body.model || model;
    const text = cleanAIText(body.choices?.[0]?.message?.content);
    if (code === 200 && isChineseAnswer(text)) {
      return { text, model: used, detail: `Code:200 | ${text.length} 字` };
    }
    const why = body.error ? body.error.message : `內容不合用（${body.choices?.[0]?.finish_reason || '空白'}）`;
    return { text: '', model: used, fatal: !isGemini && (code === 401 || code === 402), detail: `Code:${code} | ${why}` };
  } catch (err) {
    return { text: '', model, detail: err.message };
  }
}

/** 擋掉模型外露的英文思考過程：中文字要夠多，而且占文字的六成以上 */
function isChineseAnswer(text) {
  const zh = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  return zh >= 20 && zh / (zh + en) >= 0.6;
}

// 小標題固定配的圖示。模型偶爾會換圖示（例如「給你的話」變成警告符號），這裡統一改回來
const HEADING_ICONS = { 卦象全貌: '🔮', 你現在的處境: '🪞', 行動三步: '🧭', 兩種走法: '🔀', 要避開的: '⚠️', 給你的話: '🌱',
  今日基調: '🔮', 適合做的事: '🧭', 留意: '🌱', 合起來看: '🤝', 發起人這一面: '🅰️', 朋友這一面: '🅱️', 一起做一件事: '🧭' };

function fixHeadingIcons(text) {
  const titles = Object.keys(HEADING_ICONS).join('|');
  const re = new RegExp('^[ \\t]*(?:[\\p{Extended_Pictographic}\\u{1F170}\\u{1F171}\\uFE0F\\u200D][ \\t]*)+(' + titles + ')(?=$|[：: \\t])', 'gmu');
  return text.replace(re, (_, title) => HEADING_ICONS[title] + ' ' + title);
}

function cleanAIText(content) {
  return fixHeadingIcons(String(content || ''))
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .substring(0, 2400);
}

function fallbackInterpretation(agent, meaning, isPaid) {
  return `${agent.name} 這次沒有回應，先把卦義留給你：\n${meaning}\n\n` +
         `這次不扣${isPaid ? '點數' : '次數'}，可以稍後再問一次。`;
}

// ═══════════════════════════════════════════════════════
// 訊息生成
// ═══════════════════════════════════════════════════════

/**
 * 將所有非指令訊息引導至抽卡，不直接回答問題
 */
function generateGuideMessage(userMessage, agents, userAgentKey) {
  const hasAgent = userAgentKey && agents[userAgentKey];
  const agent    = hasAgent ? agents[userAgentKey] : null;

  // 感測問題關鍵詞（疑問句、情感、求助）
  const isQuestion = /[？?]|嗎|呢|怎麼|如何|為什麼|該不該|能不能|會不會|好嗎|對嗎/.test(userMessage);

  if (isQuestion && hasAgent) {
    return {
      type: 'text',
      text: `${agent.emoji} ${agent.name} 感受到你心中有所疑惑⋯\n\n` +
            `易經雲：「天機不可輕言，需誠心求問」\n\n` +
            `將你的問題化入卦中，方能得到真正的指引！\n\n` +
            `👉 輸入「/抽卡 ${userMessage.substring(0, 40)}」讓智者為你解卦\n` +
            `✨ 或輸入「/進階 ${userMessage.substring(0, 40)}」獲得完整方向指引`
    };
  }

  if (isQuestion && !hasAgent) {
    return {
      type: 'text',
      text: `🏛️ 感受到你有所疑惑⋯\n\n` +
            `在智者為你解卦之前，先輸入「/召喚」選擇你的專屬占卜師！\n\n` +
            `每位智者有不同的解卦風格，選擇與你最有緣的那位吧 ✨`
    };
  }

  // 一般閒聊 → 也引導進入流程
  const tips = [
    '想知道今天的運勢？輸入「/抽卡」就可以',
    '人生有困惑？讓智者用易經為你指引方向！輸入「/抽卡 你的問題」',
    '想獲得完整的行動指引？試試「/進階 你的問題」',
    '還沒選擇占卜師？輸入「/召喚」選擇你的專屬智者！'
  ];
  const tip = hasAgent
    ? tips[Math.floor(Math.random() * 3)]  // 已有智者時不推薦召喚
    : tips[3];

  return {
    type: 'text',
    text: `🔮 占卜殿堂等候著你⋯\n\n${tip}\n\n` +
          `📌 常用指令：\n/召喚 - 選擇智者\n/抽卡 - 今日運勢\n/抽卡 問題 - 免費占卜\n/進階 問題 - 完整解析\n/點數 - 查看點數`
  };
}

/**
 * 尚未召喚智者的提示
 */
function makeSummonPrompt() {
  return {
    type: 'text',
    text: '歡迎來到召喚師殿堂！🏛️\n\n' +
          '在智者降臨為你解卦之前，\n請先輸入「/召喚」選擇你的專屬占卜師！\n\n' +
          '✨ 每位智者擁有不同的智慧與風格，\n與你最有緣的那位，將成為你的守護智者。'
  };
}

/**
 * 升級提示（引導儲值點數）
 */
function generateUpgradeHint(agent, params) {
  return {
    type: 'flex',
    altText: '今日免費占卜已用盡',
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          { type: 'text', text: `${agent.emoji} ${agent.name} 有話要說`, weight: 'bold', size: 'lg' },
          {
            type: 'text',
            text: '今日免費占卜已用盡，明天會重新計算。\n\n有點數的話，可以用「/進階 問題」取得：\n🧭 方向行動指引\n🌱 正向鼓勵心法\n⚠️ 避免踩坑提醒',
            wrap: true, size: 'sm', color: '#555555', margin: 'md'
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          {
            type: 'button',
            action: { type: 'message', label: '查看我的點數', text: '/點數' },
            style: 'primary', color: '#E8993F'
          }
        ]
      }
    }
  };
}

function generatePointsFlexMessage(points, freeLeft, params) {
  const coffeePrice = params.COFFEE_PRICE || PARAM_DEFAULTS.COFFEE_PRICE;
  const lunchPrice  = params.LUNCH_PRICE  || PARAM_DEFAULTS.LUNCH_PRICE;

  const message = {
    type: 'flex',
    altText: `你目前有 ${points} 點，今日還有 ${freeLeft} 次免費占卜`,
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#4A2C8F',
        contents: [
          { type: 'text', text: '🌟 點數中心', color: '#FFFFFF', weight: 'bold', size: 'xl' },
          { type: 'text', text: `剩餘點數：${points} 點`, color: '#FFD700', size: 'md', margin: 'sm' },
          { type: 'text', text: `今日免費次數：${freeLeft} 次`, color: '#CCCCFF', size: 'sm' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          { type: 'text', text: '✨ 進階占卜包含：', weight: 'bold', size: 'sm' },
          { type: 'text', text: '🔮 深度卦象解析\n🧭 具體方向行動指引\n🌱 正向鼓勵與心態調整\n⚠️ 注意事項提醒', wrap: true, size: 'sm', color: '#555555' },
          { type: 'separator', margin: 'md' },
          { type: 'text', text: '選擇儲值方案：', weight: 'bold', size: 'sm', margin: 'md' },
          {
            type: 'box', layout: 'horizontal', margin: 'sm',
            contents: [
              { type: 'text', text: '☕ 一杯咖啡', size: 'sm', flex: 2 },
              { type: 'text', text: `NT$${coffeePrice}`, size: 'sm', color: '#E8993F', align: 'end', flex: 1 },
              { type: 'text', text: '→ 3點', size: 'sm', color: '#888888', align: 'end', flex: 1 }
            ]
          },
          {
            type: 'box', layout: 'horizontal', margin: 'sm',
            contents: [
              { type: 'text', text: '🍱 一頓午餐', size: 'sm', flex: 2 },
              { type: 'text', text: `NT$${lunchPrice}`, size: 'sm', color: '#E8993F', align: 'end', flex: 1 },
              { type: 'text', text: '→ 10點', size: 'sm', color: '#888888', align: 'end', flex: 1 }
            ]
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '☕ 儲值 3 點（NT$' + coffeePrice + '）', uri: params.PAYMENT_URL },
            style: 'primary', color: '#E8993F'
          },
          {
            type: 'button',
            action: { type: 'uri', label: '🍱 儲值 10 點（NT$' + lunchPrice + '）', uri: params.PAYMENT_URL },
            style: 'primary', color: '#4A90E2'
          }
        ]
      }
    }
  };

  // 還沒設定收款網址（Parameters 的 PAYMENT_URL）時，不顯示方案和按鈕，避免點了沒反應
  if (!/^https:/.test(params.PAYMENT_URL || '')) {
    delete message.contents.footer;
    message.contents.body.contents = message.contents.body.contents.slice(0, 3).concat(
      { type: 'text', text: '線上儲值還沒開放。', size: 'sm', color: '#888888', margin: 'md', wrap: true });
  }
  return message;
}

/**
 * 智者選擇 Flex Message（Carousel）
 */
function generateAgentSelectionMessage(agents) {
  const agentKeys = Object.keys(agents);

  if (agentKeys.length <= 4) {
    return {
      type: 'template',
      altText: '請選擇你要召喚的智者',
      template: {
        type: 'buttons',
        text: '🏛️ 召喚師殿堂\n\n請選擇你要召喚的歷史智者：',
        actions: agentKeys.slice(0, 4).map(key => ({
          type: 'message',
          label: `${agents[key].emoji} ${agents[key].name}`,
          text: `/選擇 ${agents[key].name}`
        }))
      }
    };
  }

  const bubbles = agentKeys.map(key => {
    const agent = agents[key];
    const intro = agent.intro?.length > 120 ? agent.intro.substring(0, 120) + '…' : (agent.intro || '');

    const bubble = {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          { type: 'text', text: `${agent.emoji} ${agent.name}`, weight: 'bold', size: 'md' },
          ...(intro ? [{ type: 'text', text: intro, size: 'sm', wrap: true, color: '#666666', margin: 'sm' }] : [])
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{
          type: 'button',
          action: { type: 'message', label: '✨ 召喚此智者', text: `/選擇 ${agent.name}` },
          style: 'primary', color: '#4A2C8F'
        }]
      }
    };

    if (agent.portrait?.startsWith('http')) {
      bubble.hero = { type: 'image', url: agent.portrait, size: 'full', aspectMode: 'cover' };
    }

    return bubble;
  });

  return {
    type: 'flex',
    altText: '請選擇你要召喚的智者',
    contents: { type: 'carousel', contents: bubbles }
  };
}

/**
 * 智者召喚確認 Flex Message
 */
function generateAgentConfirmMessage(agent, params) {
  const bubble = {
    type: 'bubble',
    body: {
      type: 'box',
      layout: 'vertical',
      spacing: 'md',
      contents: [
        { type: 'text', text: '✨ 召喚成功！', weight: 'bold', size: 'xl', color: '#4A2C8F' },
        { type: 'text', text: `${agent.emoji} ${agent.name} 已降臨！`, size: 'lg', wrap: true },
        { type: 'separator', margin: 'md' },
        {
          type: 'text',
          text: `💡 開始你的占卜之旅：\n\n• /抽卡（今日運勢，每天一張）\n• /抽卡 問題（每日免費 ${params.FREE_DAILY} 次）\n• /進階 問題（完整指引，每次 ${params.PAID_PER_READ} 點）\n• /紀錄（最近抽過的卦）\n• /點數（查看餘額）`,
          wrap: true, size: 'sm', color: '#555555', margin: 'md'
        }
      ]
    }
  };

  if (agent.portrait?.startsWith('http')) {
    bubble.hero = { type: 'image', url: agent.portrait, size: 'full', aspectMode: 'cover' };
  }

  return { type: 'flex', altText: `已召喚 ${agent.name}，可以開始占卜了！`, contents: bubble };
}

// ═══════════════════════════════════════════════════════
// 工具函式
// ═══════════════════════════════════════════════════════


/** 用 HtmlService 才會直接回 200；ContentService 會先轉址（302），LINE 會判定為錯誤 */
function okResponse() {
  return HtmlService.createHtmlOutput('OK');
}


/** 呼叫 LINE API，成功回傳 true */
function callLine(kind, payload, params) {
  const url = kind === 'loading'
    ? 'https://api.line.me/v2/bot/chat/loading/start'
    : 'https://api.line.me/v2/bot/message/' + kind;
  try {
    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      headers: { 'Authorization': `Bearer ${params.LINE_CHANNEL_ACCESS_TOKEN}` },
      payload: JSON.stringify(payload)
    });
    const code = res.getResponseCode();
    if (code >= 200 && code < 300) return true;
    logToSheet('System', '', 'LINE Error', '', kind, '', '', `Code:${code} ${res.getContentText()}`, 'LINE API');
  } catch (err) {
    logToSheet('System', '', 'LINE Error', '', kind, '', '', err.message, 'LINE API');
  }
  return false;
}

/**
 * 送出訊息。先用 reply（不占每月推播則數），逾時或失敗才用 push。
 * 有給 plain 時，卡片被 LINE 退件會改送純文字，不會讓用戶空等。
 */
function send(ctx, messages, question, domain, params, plain) {
  const versions = plain ? [messages, plain] : [messages];
  let via = '';
  for (const msgs of versions) {
    if (callLine('reply', { replyToken: ctx.replyToken, messages: msgs }, params)) via = 'reply';
    else if (ctx.chatId && callLine('push', { to: ctx.chatId, messages: msgs }, params)) via = 'push';
    if (via) break;
  }
  if (domain !== '解卦') {
    logToSheet(ctx.userId, ctx.groupId, 'Reply', question, domain, '', '', via || '送出失敗', 'LINE API');
  }
  return !!via;
}

/** 等待動畫，只有一對一聊天支援 */
function showLoading(ctx, params) {
  if (!ctx.groupId) callLine('loading', { chatId: ctx.userId, loadingSeconds: 60 }, params);
}

function withQuickReply(message) {
  message.quickReply = {
    items: [['🌅 今日運勢', '/抽卡'], ['🤝 合卦', '/合卦'], ['🀄 圖鑑', '/圖鑑'], ['📜 紀錄', '/紀錄'], ['🏛️ 換智者', '/召喚'], ['🎛️ 模式', '/模式'], ['🌟 點數', '/點數'], ['❓ 說明', '/說明']]
      .map(([label, text]) => ({ type: 'action', action: { type: 'message', label, text } }))
  };
  return message;
}

/** 'google/gemma-4-31b-it:free' → 'gemma-4-31b-it（免費）' */
function modelLabel(model) {
  const id = String(model || '');
  return id.split('/').pop().replace(/:free$/, '') + (/:free$/.test(id) ? '（免費）' : '');
}

function generateModeMessage(ctx, params, switched) {
  const isFun = getUserMode(ctx.userId) === 'fun';
  const detail = isFun
    ? '只使用免費模型，忙線時會比較慢，文筆也可能忽好忽壞。'
    : params.GEMINI_API_KEY
      ? '優先使用付費模型，解讀比較穩定。'
      : '付費模型還沒開通，目前和歡樂模式一樣使用免費模型。';
  return {
    type: 'text',
    text: `${switched ? '已切換到' : '目前是'}${isFun ? '😄 歡樂模式' : '🔮 標準模式'}\n${detail}\n\n` +
          '每次解卦的最下面會標出實際使用的模型。次數和點數的算法兩種模式相同。',
    quickReply: {
      items: [isFun ? ['🔮 標準模式', '/標準模式'] : ['😄 歡樂模式', '/歡樂模式'], ['🌅 今日運勢', '/抽卡']]
        .map(([label, text]) => ({ type: 'action', action: { type: 'message', label, text } }))
    }
  };
}

/** Parameters 的 CHAT_BOT_ID（例：@abc1234d）。沒填或格式不對就回傳空字串，按鈕不會出現 */
function chatBotId(params) {
  const id = String(params.CHAT_BOT_ID || '').trim();
  return /^@[A-Za-z0-9._-]+$/.test(id) ? id : '';
}

/** 用文字指令而不是直接放連結，這樣 Logs 才數得到點擊次數（類型 Reply、分類「聊聊」） */
function addChatButton(bubble, card) {
  bubble.footer = bubble.footer || { type: 'box', layout: 'vertical', spacing: 'sm', contents: [] };
  bubble.footer.contents.push({
    type: 'button', style: 'link', color: '#F3D98B', height: 'sm',
    action: { type: 'message', label: '想多聊聊這張卡', text: `/聊聊 ${card.卦名} ${card.正逆位}` }
  });
}

/** 找出抽到這張卡時問的問題。LINE 連結上限 1000 字元，中文編碼後一字佔 9，所以最多帶 60 字 */
function lastQuestion(userId, cardLabel) {
  const row = book().getSheetByName(SHEET_NAMES.LOGS).getDataRange().getValues().reverse()
    .find(r => r[1] === userId && /^抽卡-(免費|進階)$/.test(r[3]) && `${r[6]} ${r[7]}` === cardLabel);
  if (!row) return '';
  const chars = Array.from(String(row[4]).replace(/^'/, '').replace(/\s+/g, ' ').trim());
  return chars.slice(0, 60).join('') + (chars.length > 60 ? '…' : '');
}

/** 連結會打開對方聊天室並預填一句話（含剛才問的問題），用戶看得到、改得了，由他自己按送出 */
function generateChatMessage(ctx, arg, params) {
  const id = chatBotId(params);
  if (ctx.groupId) return { type: 'text', text: '想多聊聊的話，請私訊我抽卡，再按卡片上的按鈕。' };
  if (!id) return withQuickReply({ type: 'text', text: '聊聊功能還沒開放，可以先再抽一張卡。' });
  const name  = params.CHAT_BOT_NAME || '慧敏';
  const card  = String(arg || '').replace(/\s+/g, ' ').trim().substring(0, 20);
  const asked = card ? lastQuestion(ctx.userId, card) : '';
  const draft = !card ? '我從易靈子過來，想找你聊聊。'
    : asked ? `我剛在易靈子問「${asked}」，抽到「${card}」，想聊聊。` : `我剛在易靈子抽到「${card}」，想聊聊這張卡。`;
  return {
    type: 'flex',
    altText: `找${name}多聊聊`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'md',
        contents: [
          { type: 'text', text: `找${name}多聊聊`, weight: 'bold', size: 'lg', color: '#2D1B69' },
          { type: 'text', wrap: true, size: 'sm', color: '#555555',
            text: `${name}是另一位 AI 聊天夥伴，會陪你慢慢聊。\n\n按下後會打開${name}的聊天室，並幫你填好第一句話，裡面有你剛才的問題。送出前可以修改，不送就不會傳過去。` }
        ]
      },
      footer: {
        type: 'box', layout: 'vertical',
        contents: [{
          type: 'button', style: 'primary', color: '#2D1B69',
          action: { type: 'uri', label: `去找${name}`.substring(0, 20),
            uri: `https://line.me/R/oaMessage/${encodeURIComponent(id)}/?${encodeURIComponent(draft)}` }
        }]
      }
    }
  };
}

/** 例：觀・風行地上 */
function releaseName(release) {
  return release.hexagram + '・' + release.codename;
}

function generateVersionMessage() {
  const now = RELEASES[0];
  const list = notes => notes.map(n => '・' + n).join('\n');
  const older = RELEASES.slice(1, 4)
    .map(r => `v${r.version} ${releaseName(r)}（${r.date}）\n${list(r.notes)}`).join('\n\n');
  return {
    type: 'text',
    text: `📜 易靈子 v${now.version}\n代號「${releaseName(now)}」\n${now.meaning}\n\n` +
          `本次更新（${now.date}）\n${list(now.notes)}\n\n── 先前版本 ──\n${older}`,
    quickReply: {
      items: [['🌅 今日運勢', '/抽卡'], ['❓ 說明', '/說明']]
        .map(([label, text]) => ({ type: 'action', action: { type: 'message', label, text } }))
    }
  };
}

function generateHelpMessage(params, isWelcome) {
  return {
    type: 'text',
    text: (isWelcome ? '🔮 歡迎來到易靈子！先用「/召喚」選一位智者，再把心裡的問題交給六十四卦。\n\n' : '📌 易靈子使用說明\n\n') +
          `/召喚　選擇智者\n/抽卡　今日運勢，每天一張\n/抽卡 問題　簡短解讀，每日免費 ${params.FREE_DAILY} 次\n` +
          `/進階 問題　完整解讀，每次 ${params.PAID_PER_READ} 點\n/合卦　邀朋友各抽一張一起看\n/紀錄　最近 5 次抽卡與準度\n/圖鑑　收集到的六十四卦\n/歡樂模式　只用免費模型\n/標準模式　優先用較穩定的模型\n/點數　查看餘額\n/版本　更新紀錄\n\n` +
          '你的提問會送給 AI 解讀並留下紀錄，請不要輸入個人機密。\n占卜僅供娛樂與自我反思，重要決定請諮詢專業人士。\n\n' +
          `目前版本 v${BOT_VERSION} ${releaseName(RELEASES[0])}`
  };
}

function generateCareMessage() {
  return {
    type: 'text',
    text: '看到你這樣說，我很在意。這件事不適合交給占卜，請讓真人陪你。\n\n' +
          '安心專線 1925（24 小時）\n生命線 1995\n張老師 1980\n有立即危險，請撥 119 或 110。\n\n' +
          '也可以現在就打給一位你信任的人，請他陪著你。'
  };
}

function generateHistoryMessage(ctx) {
  if (ctx.groupId) return { type: 'text', text: '抽卡紀錄只在一對一聊天提供，請私訊我「/紀錄」。' };
  const rows = book().getSheetByName(SHEET_NAMES.LOGS).getDataRange().getValues()
    .filter(r => r[1] === ctx.userId && String(r[3]).startsWith('抽卡-')).slice(-5).reverse();
  if (rows.length === 0) return { type: 'text', text: '還沒有抽卡紀錄。輸入「/抽卡 你的問題」試試看。' };
  const accuracy = accuracySummary(ctx.userId);
  return {
    type: 'text',
    text: '📜 最近抽過的卦\n\n' + rows.map(r =>
      `${Utilities.formatDate(new Date(r[0]), 'Asia/Taipei', 'MM/dd HH:mm')}　${r[6]}（${r[7]}）\n${String(r[4]).substring(0, 40)}`
    ).join('\n\n') + (accuracy ? '\n\n' + accuracy : '')
  };
}


// ═══════════════════════════════════════════════════════
// FlexTemplate 工作表讀取與渲染
// ═══════════════════════════════════════════════════════

/**
 * 讀取卡片模板：預設用程式內建的版型，工作表有同名模板（card_luxe、paid_luxe、fortune_luxe）就改用工作表的
 * 欄位：Flex_Name | FlexDescribe | Timetag | card_template
 * 回傳 Map：{ [Flex_Name]: templateJsonString }
 */
function getFlexTemplates() {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.FLEX);
    if (!sheet) {
      logToSheet('System', '', 'FlexTemplate', '', '', '', '', 'FlexTemplate 工作表不存在', 'none');
      return builtInTemplates();
    }

    const data      = sheet.getDataRange().getValues();
    const templates = builtInTemplates();

    // 第一列為表頭（Flex_Name / FlexDescribe / Timetag / card_template）
    for (let i = 1; i < data.length; i++) {
      const name    = String(data[i][0] || '').trim();
      const jsonStr = String(data[i][3] || '').trim(); // D 欄：card_template
      if (name && jsonStr) {
        templates[name] = jsonStr;
      }
    }

    logToSheet('System', '', 'FlexTemplate', '', '', '', '',
      '已載入模板：' + Object.keys(templates).join(', '), 'none');
    return templates;

  } catch (err) {
    logToSheet('System', '', 'FlexTemplate Error', '', '', '', '', err.message, 'none');
    return builtInTemplates();
  }
}


/**
 * 將 Flex 模板替換佔位符後，把 AI 解析文字注入 footer 上方的 box
 * 佔位符 (interpretation) 代表 AI 解析文字區塊
 * 若模板內沒有 (interpretation)，則自動在 footer 前插入一個文字 box
 */
function renderFlexCardWithInterpretation(templateName, card, question, agent, interpretation, templates, footnote, badges, extra) {
  try {
    const raw = templates[templateName];
    if (!raw) return null;

    // 值要先跳脫引號與換行，否則會弄壞 JSON
    const values = {
      '(image)': card.圖片URL, '(number)': card.序號, '(hexagram)': card.卦名, '(symbol)': card.象徵,
      '(P/N)': card.卦義, '(animal)': card.靈獸, '(question)': question, '(agent)': agent.name,
      '(emoji)': agent.emoji || '🔮', '(position)': card.正逆位, '(fullname)': fullHexagramName(card.卦名), '(interpretation)': interpretation
    };
    const rendered = raw.replace(/\((?:image|number|hexagram|symbol|P\/N|animal|question|agent|emoji|position|fullname|interpretation)\)/g,
      key => JSON.stringify(String(values[key] || '')).slice(1, -1));

    const bubble = JSON.parse(rendered);

    const theme = THEMES[templateName] || THEMES.card_luxe;
    const panel = findBox(bubble, 'panel') || bubble.body;
    const lines = hexagramLines(card.卦名, card.正逆位 === '逆位', theme);
    const slot  = findBox(bubble, 'hexagram');
    if (slot && lines) slot.contents = lines;
    if (badges && badges.length) {
      panel.contents.push({ type: 'box', layout: 'horizontal', spacing: 'sm', margin: 'lg',
        contents: badges.map(b => ({ type: 'box', layout: 'vertical', cornerRadius: '20px', borderWidth: '1px', borderColor: theme.line,
          paddingAll: '6px', contents: [{ type: 'text', text: b, size: 'xxs', color: theme.gold, align: 'center' }] })) });
    }
    if (extra) panel.contents.push(extra);
    if (!raw.includes('(interpretation)')) {
      panel.contents.push({
        type: 'box', layout: 'vertical', margin: 'lg', paddingAll: '16px', cornerRadius: '14px',
        backgroundColor: theme.panel, borderWidth: '1px', borderColor: theme.line,
        contents: [{ type: 'text', text: agent.emoji + ' ' + agent.name + '解卦', size: 'sm', color: theme.gold, weight: 'bold' }]
          .concat(interpretationBlocks(interpretation, theme))
      });
    }
    if (footnote) {
      panel.contents.push({ type: 'text', text: footnote, size: 'xxs', color: theme.dim, align: 'center', wrap: true, margin: 'lg' });
    }

    return {
      type:     'flex',
      altText:  agent.emoji + ' ' + agent.name + ' 抽到 ' + card.卦名 + '（' + card.正逆位 + '）',
      contents: bubble
    };

  } catch (err) {
    logToSheet('System', '', 'FlexRender Error', '', '', card.卦名, card.正逆位,
      err.message + ' | template:' + templateName, 'none');
    return null;
  }
}


// ── 內建版型：夜空鎏金（免費）、緋紅鎏金（進階）、破曉（今日運勢）──
const THEMES = {
  card_luxe:    { top: '#1B1140', bottom: '#0B0720', gold: '#F3D98B', line: '#8A6D3B', text: '#F4EEDF', dim: '#8F86AD', panel: '#241850', title: '六十四卦', button: '進階再占一次', next: '/進階 (question)' },
  paid_luxe:    { top: '#4A0F24', bottom: '#17050F', gold: '#FFD977', line: '#B8863B', text: '#FFF3E0', dim: '#B78A93', panel: '#5A1730', title: '✦ 進階解卦 ✦', button: '再問一題', next: '/進階' },
  fortune_luxe: { top: '#123B4A', bottom: '#081A2B', gold: '#FFE0A3', line: '#B08D57', text: '#F2F6F3', dim: '#86A3AE', panel: '#164656', title: '今日運勢', button: '進階問今天', next: '/進階 我今天要注意什麼' }
};

function builtInTemplates() {
  const out = {};
  Object.keys(THEMES).forEach(name => { out[name] = JSON.stringify(luxeBubble(THEMES[name], name)); });
  return out;
}

/** 圖片下緣壓一層漸層，把卦名疊在圖上，也蓋掉部分卡圖底部的亂碼字 */
function luxeBubble(t, name) {
  const fact = (label, value) => ({ type: 'box', layout: 'baseline', spacing: 'md', contents: [
    { type: 'text', text: label, size: 'xs', color: t.dim, flex: 1 },
    { type: 'text', text: value, size: 'sm', color: t.text, flex: 5, wrap: true }] });
  const rule = { type: 'box', layout: 'horizontal', margin: 'lg', alignItems: 'center', spacing: 'md', contents: [
    { type: 'box', layout: 'vertical', height: '1px', backgroundColor: t.line, contents: [], flex: 1 },
    { type: 'text', text: '◆', size: 'xxs', color: t.gold, flex: 0 },
    { type: 'box', layout: 'vertical', height: '1px', backgroundColor: t.line, contents: [], flex: 1 }] };
  return {
    type: 'bubble', size: 'mega',
    styles: { footer: { backgroundColor: t.bottom } },
    body: { type: 'box', layout: 'vertical', paddingAll: '0px', backgroundColor: t.bottom,
      contents: [
        { type: 'box', layout: 'vertical', contents: [
          { type: 'image', url: '(image)', size: 'full', aspectMode: 'cover', aspectRatio: '3:4', action: { type: 'uri', uri: '(image)' } },
          { type: 'box', layout: 'vertical', position: 'absolute', offsetTop: '12px', offsetStart: '12px', cornerRadius: '20px',
            backgroundColor: t.bottom + 'CC', borderWidth: '1px', borderColor: t.gold, paddingAll: '5px', paddingStart: '12px', paddingEnd: '12px',
            contents: [{ type: 'text', text: t.title, size: 'xs', color: t.gold, weight: 'bold' }] },
          { type: 'box', layout: 'horizontal', position: 'absolute', offsetBottom: '0px', offsetStart: '0px', offsetEnd: '0px',
            paddingAll: '20px', paddingTop: '70px', paddingBottom: '14px', alignItems: 'flex-end',
            background: { type: 'linearGradient', angle: '0deg', startColor: t.top, centerColor: t.top + 'F2', centerPosition: '62%', endColor: t.top + '00' },
            contents: [
              { type: 'box', layout: 'vertical', flex: 1, contents: [
                { type: 'text', text: '第 (number) 卦・(fullname)', size: 'xs', color: t.gold },
                { type: 'text', text: '(hexagram)', size: '3xl', weight: 'bold', color: '#FFFFFF' },
                { type: 'text', text: '(position)', size: 'sm', weight: 'bold', color: t.gold }] },
              { type: 'box', layout: 'vertical', id: 'hexagram', width: '54px', flex: 0, spacing: '5px', paddingBottom: '6px', contents: [] }] }
        ] },
        { type: 'box', layout: 'vertical', id: 'panel', paddingAll: '20px', paddingTop: '10px',
          background: { type: 'linearGradient', angle: '180deg', startColor: t.top, endColor: t.bottom }, contents: [
          { type: 'text', text: '「(P/N)」', size: 'md', align: 'center', color: t.gold, wrap: true, lineSpacing: '6px' },
          rule,
          { type: 'box', layout: 'vertical', margin: 'lg', spacing: 'sm', contents: (name === 'fortune_luxe' ? [] : [fact('你問', '(question)')])
            .concat(fact('靈獸', '(animal)'), fact('象徵', '(symbol)')) }
        ] }
      ] },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '16px', paddingTop: '4px', contents: [
      { type: 'box', layout: 'vertical', cornerRadius: '24px', paddingAll: '12px', action: { type: 'message', label: t.button, text: t.next },
        background: { type: 'linearGradient', angle: '90deg', startColor: '#C9963F', centerColor: '#F8E3A0', endColor: '#C9963F' },
        contents: [{ type: 'text', text: t.button, align: 'center', weight: 'bold', size: 'sm', color: '#2A1606' }] }] }
  };
}

/** 依 id 找出盒子，找到後拿掉 id（LINE 不接受自訂欄位） */
function findBox(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) { delete node.id; return node; }
  for (const child of Object.values(node)) {
    const hit = findBox(child, id);
    if (hit) return hit;
  }
  return null;
}

// 卦名 → 上卦、下卦
const HEXAGRAMS = ('乾天天 坤地地 屯水雷 蒙山水 需水天 訟天水 師地水 比水地 小畜風天 履天澤 泰地天 否天地 同人天火 大有火天 謙地山 豫雷地 ' +
  '隨澤雷 蠱山風 臨地澤 觀風地 噬嗑火雷 賁山火 剝山地 復地雷 無妄天雷 大畜山天 頤山雷 大過澤風 坎水水 離火火 咸澤山 恆雷風 ' +
  '遯天山 大壯雷天 晉火地 明夷地火 家人風火 睽火澤 蹇水山 解雷水 損山澤 益風雷 夬澤天 姤天風 萃澤地 升地風 困澤水 井水風 ' +
  '革澤火 鼎火風 震雷雷 艮山山 漸風山 歸妹雷澤 豐雷火 旅火山 巽風風 兌澤澤 渙風水 節水澤 中孚風澤 小過雷山 既濟水火 未濟火水')
  .split(' ').reduce((map, x) => { map[x.slice(0, -2)] = [x.slice(-2, -1), x.slice(-1)]; return map; }, {});
// 由下往上，1 是陽爻
const TRIGRAMS = { 天: '111', 澤: '110', 火: '101', 雷: '100', 風: '011', 水: '010', 山: '001', 地: '000' };

function findHexagram(name) {
  const key = String(name || '').replace(/卦$/, '').trim();
  const alias = { 无妄: '無妄', 恒: '恆', 遁: '遯', 習坎: '坎' }[key] || key;
  return HEXAGRAMS[alias] ? { name: alias, upper: HEXAGRAMS[alias][0], lower: HEXAGRAMS[alias][1] } : null;
}

/** 鼎 → 火風鼎、乾 → 乾為天 */
function fullHexagramName(name) {
  const h = findHexagram(name);
  if (!h) return String(name || '');
  return h.upper === h.lower ? `${h.name}為${h.upper}` : h.upper + h.lower + h.name;
}

/** 用小方塊畫出六爻。認不得卦名就不畫 */
function hexagramLines(name, reversed, theme) {
  const h = findHexagram(name);
  if (!h) return null;
  const color = reversed ? '#C9CEDA' : theme.gold;
  const bar = () => ({ type: 'box', layout: 'vertical', height: '5px', flex: 1, cornerRadius: '2px', backgroundColor: color, contents: [] });
  return (TRIGRAMS[h.lower] + TRIGRAMS[h.upper]).split('').reverse().map(yang =>
    ({ type: 'box', layout: 'horizontal', spacing: '10px', contents: yang === '1' ? [bar()] : [bar(), bar()] }));
}

function albumBadges(before, after) {
  return [`${after.length > before.length ? '✨ 新卦入冊' : '圖鑑'} ${after.length}／64`];
}

/** 今日小幸運：同一人同一天固定，只是好玩 */
function luckyRow(seed) {
  let h = 7;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const pick = (list, salt) => list[Math.floor(h / salt) % list.length];
  const t = THEMES.fortune_luxe;
  const cell = (label, value) => ({ type: 'box', layout: 'vertical', flex: 1, spacing: 'xs', contents: [
    { type: 'text', text: label, size: 'xxs', color: t.dim, align: 'center' },
    { type: 'text', text: String(value), size: 'sm', color: t.gold, weight: 'bold', align: 'center' }] });
  return { type: 'box', layout: 'horizontal', margin: 'lg', contents: [
    cell('幸運色', pick(['月白', '朱紅', '靛藍', '竹青', '琥珀', '藕粉', '墨黑', '鵝黃'], 1)),
    cell('幸運數字', h % 9 + 1),
    cell('幸運方位', pick(['東', '東南', '南', '西南', '西', '西北', '北', '東北'], 97))] };
}

/** 六十四卦圖鑑：8×8，抽到過的點亮 */
function generateAlbumMessage(journey) {
  const t = THEMES.card_luxe;
  const has = journey.collected;
  const names = Object.keys(HEXAGRAMS);
  const rows = [];
  for (let i = 0; i < 64; i += 8) {
    rows.push({ type: 'box', layout: 'horizontal', spacing: '4px', contents: names.slice(i, i + 8).map((name, k) => {
      const on = has.includes(i + k + 1);
      return { type: 'box', layout: 'vertical', flex: 1, height: '30px', cornerRadius: '6px', justifyContent: 'center',
        backgroundColor: on ? '#D9AE57' : t.panel,
        contents: [{ type: 'text', text: on ? name : String(i + k + 1), size: 'xxs', align: 'center', color: on ? '#2A1606' : t.dim }] };
    }) });
  }
  return {
    type: 'flex', altText: `六十四卦圖鑑：已收集 ${has.length}／64`,
    contents: { type: 'bubble', size: 'mega', body: { type: 'box', layout: 'vertical', paddingAll: '20px',
      background: { type: 'linearGradient', angle: '180deg', startColor: t.top, endColor: t.bottom },
      contents: [
        { type: 'text', text: '六十四卦圖鑑', size: 'xl', weight: 'bold', color: t.gold, align: 'center' },
        { type: 'text', text: has.length === 64 ? '六十四卦全數點亮，圓滿。' : `已點亮 ${has.length}／64，每抽到新卦就亮一格`, size: 'xs', color: t.text, align: 'center', margin: 'sm' },
        { type: 'box', layout: 'vertical', margin: 'lg', spacing: '4px', contents: rows },
        { type: 'text', text: journey.streak && [dayKey(), dayKey(-1)].includes(journey.day) ? `🔥 今日運勢連續 ${journey.streak} 天` : '輸入「/抽卡」看今日運勢，開始累積連續天數', size: 'xs', color: t.gold, align: 'center', margin: 'lg', wrap: true }
      ] } }
  };
}

/** 把解讀拆成段落；emoji 開頭的短句當小標題加粗 */
function interpretationBlocks(text, theme) {
  const blocks = [];
  String(text || '').split('\n').map(l => l.trim()).filter(Boolean).forEach(line => {
    const m = line.match(/^((?:🔮|🪞|🧭|🔀|🌱|🤝|🅰️?|🅱️?|⚠️?)\s*[^：:\n]{0,10})[：:]?\s*(.*)$/u);
    if (m) {
      blocks.push({ type: 'text', text: m[1].trim(), wrap: true, size: 'sm', weight: 'bold', color: theme.gold, margin: 'lg' });
      if (!m[2]) return;
      line = m[2];
    }
    blocks.push({ type: 'text', text: line, wrap: true, size: 'sm', color: theme.text, margin: 'sm', lineSpacing: '7px' });
  });
  return blocks.length ? blocks : [{ type: 'text', text: '（沒有內容）', size: 'sm', color: theme.text }];
}

/** 不給 no 就隨機抽；給 no 和正逆位就取回指定的卡 */
function drawCard(params, no, position) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.CARDS);
    const data  = sheet.getDataRange().getValues();

    if (data.length <= 1) throw new Error('64Cards 無有效資料');

    const row = (no && data.slice(1).find(r => Number(r[0]) === Number(no))) || data[Math.floor(Math.random() * (data.length - 1)) + 1];
    const imageUrl = row[12]?.startsWith('http')
      ? row[12]
      : 'https://raw.githubusercontent.com/chrixtal/Line64Cards/refs/heads/main/64Cards/404.png';
    const isPositive = position ? position === '正位' : Math.random() > 0.5;

    return {
      序號:  row[0],
      卦名:  row[1]  || '未知卦象',
      正逆位: isPositive ? '正位' : '逆位',
      卦象:  row[2]  || '',
      靈獸:  row[3]  || '未知靈獸',
      象徵:  row[4]  || '',
      卦義:  isPositive ? (row[5] || '') : (row[6] || '此卦玄機深奧'),
      圖片URL: imageUrl,
      配圖URL: row[13] || ''
    };
  } catch (err) {
    Logger.log(`drawCard 錯誤：${err.message}`);
    return {
      序號: 1, 卦名: '乾', 正逆位: '正位', 卦象: '天行健，君子以自強不息',
      靈獸: '龍', 象徵: '創造力與領導力', 卦義: '剛健中正，自強不息',
      圖片URL: 'https://raw.githubusercontent.com/chrixtal/Line64Cards/refs/heads/main/64Cards/1.jpg',
      配圖URL: ''
    };
  }
}

// 同一次執行只開一次試算表
let bookCache = null;
function book() {
  return bookCache || (bookCache = SpreadsheetApp.openById(SHEET_ID));
}

/** 避免用戶輸入的 = 開頭文字被試算表當成公式執行 */
function safeCell(value) {
  const text = String(value === undefined || value === null ? '' : value).substring(0, 1000);
  return /^[=+\-@'\t\r]/.test(text) ? "'" + text : text;
}

// 紀錄先暫存，doPost 結束時一次寫入
let logBuffer = [];
function logToSheet(userId, groupId, type, question, domain, hexagram, position, message, model) {
  logBuffer.push([new Date()].concat(
    [userId, groupId, type, question, domain, hexagram, position, message, model || 'unknown'].map(safeCell)));
}

function flushLogs() {
  if (logBuffer.length === 0) return;
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const sheet = book().getSheetByName(SHEET_NAMES.LOGS);
    const start = sheet.getLastRow() + 1;
    const extra = start + logBuffer.length - 1 - sheet.getMaxRows();
    if (extra > 0) sheet.insertRowsAfter(sheet.getMaxRows(), extra);
    sheet.getRange(start, 1, logBuffer.length, 10).setValues(logBuffer);
    logBuffer = [];
    SpreadsheetApp.flush();
  } catch (err) {
    Logger.log(`flushLogs 失敗：${err.message}`);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 初始化 UserPoints 工作表（第一次使用時呼叫，或手動執行）
 * 建立表頭：userId | points | freeTodayUsed | freeDate
 */
function initUserPointsSheet() {
  try {
    const ss    = book();
    let sheet   = ss.getSheetByName(SHEET_NAMES.POINTS);

    if (!sheet) {
      sheet = ss.insertSheet(SHEET_NAMES.POINTS);
      Logger.log('UserPoints 工作表已建立');
    }

    // 若第一列不是表頭則插入
    const firstRow = sheet.getRange(1, 1, 1, 4).getValues()[0];
    if (firstRow[0] !== 'userId') {
      sheet.insertRowBefore(1);
      sheet.getRange(1, 1, 1, 4).setValues([['userId', 'points', 'freeTodayUsed', 'freeDate']]);
      sheet.getRange(1, 1, 1, 4).setFontWeight('bold');
      Logger.log('UserPoints 表頭已設定');
    }

    // 移除重複的 userId（保留最新的一筆）
    const data = sheet.getDataRange().getValues();
    const seen = new Set();
    const rowsToDelete = [];

    // 從最後一列往前掃，先出現的是最新的（appendRow 往下加）
    for (let i = data.length - 1; i >= 1; i--) {
      const uid = data[i][0];
      if (!uid) continue;
      if (seen.has(uid)) {
        rowsToDelete.push(i + 1); // 1-based
      } else {
        seen.add(uid);
      }
    }

    // 由下往上刪，避免 index 位移
    rowsToDelete.sort((a, b) => b - a).forEach(r => sheet.deleteRow(r));
    Logger.log(`已清除 ${rowsToDelete.length} 筆重複 userId`);

  } catch (err) {
    Logger.log(`initUserPointsSheet 錯誤：${err.message}`);
  }
}

function rotateLogs() {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.LOGS);
    if (sheet.getLastRow() > 5000) {
      sheet.copyTo(book())
           .setName(`Logs_${Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd_HHmmss')}`);
      if (sheet.getLastRow() > 2) sheet.deleteRows(2, sheet.getLastRow() - 1);
    }
  } catch (err) {
    Logger.log(`rotateLogs 失敗：${err.message}`);
  }
}

function getColorForHexagram(hexagram) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.COLORS);
    const data  = sheet.getDataRange().getValues();
    const row   = data.find(r => r[1] === hexagram);
    if (row) return [row[10], row[11]];
  } catch (err) {
    Logger.log(`getColorForHexagram 錯誤：${err.message}`);
  }
  return ['#4A90E2', '#FFFFFF'];
}



/**
 * 「想多聊聊這張卡」點擊統計：在編輯器選這個函式按「執行」。
 * 分母是上線後一對一且成功送達的抽卡，分子是按鈕送出的「/聊聊 卦名 正逆位」。含輪替出去的 Logs_ 分頁。
 */
function chatReport() {
  const since = new Date('2026-12-29T00:00:00+08:00');
  const rows = book().getSheets().filter(s => /^Logs(_|$)/.test(s.getName()))
    .flatMap(s => s.getDataRange().getValues()).filter(r => r[0] instanceof Date && r[0] >= since);
  const draws = rows.filter(r => /^抽卡-/.test(r[3]) && !r[2] && /解讀:成功 送達:成功/.test(r[8]));
  const clicks = rows.filter(r => r[3] === 'Reply' && !r[2] && r[5] === '聊聊' && /^[/／]\s*聊聊\s*\S/.test(r[4]));
  const users = list => new Set(list.map(r => r[1])).size;
  const rate = draws.length ? (clicks.length / draws.length * 10).toFixed(1) : '0';
  const report = `抽卡 ${draws.length} 次（${users(draws)} 人），按聊聊 ${clicks.length} 次（${users(clicks)} 人），` +
    `每 10 次抽卡 ${rate} 次點擊；目標是 1 次以上`;
  console.log(report);
  return report;
}

/**
 * 部署前檢查：在編輯器選這個函式按「執行」。
 * 用 LINE 的檢查功能確認所有卡片格式，不會發送訊息；另外試跑一次進階解卦，看長度與段落。
 */
function selfCheck() {
  const params = getParameters();
  const agents = buildAIAgents(params);
  const agent  = agents[Object.keys(agents)[0]];
  const ctx    = { userId: 'SELF_CHECK', chatId: '', groupId: '', replyToken: '' };
  const card   = drawCard(params, 50, '逆位');
  const paid   = getAIInterpretation('我該不該換工作？', card, agent, 'paid', params, false);
  const text   = paid.ok ? paid.text : '🔮 卦象全貌\n測試文字';
  const flexes = Object.keys(THEMES).map(name => {
    const flex = renderFlexCardWithInterpretation(name, card, '我該不該換工作？', agent, text, getFlexTemplates(), '檢查用',
      ['🔥 連續 3 天', '圖鑑 12／64'], name === 'fortune_luxe' ? luckyRow('check') : null);
    addChatButton(flex.contents, card);
    return [name, withQuickReply(flex)];
  }).concat([['圖鑑', withQuickReply(generateAlbumMessage({ collected: [1, 50, 64], streak: 3, day: dayKey() }))],
    ['聊聊', generateChatMessage(ctx, '鼎卦 逆位', params)],
    ['準度詢問', generateAskMessage('鼎 逆位')],
    ['合卦邀請', withQuickReply(generateInviteMessage(card, 'ABC234', '要不要一起創業', ownBotId(params) || '@check'))],
    ['合卦結果', pairMessages(agent, card, drawCard(params, 1, '正位'), '要不要一起創業', '🤝 合起來看\n測試文字', 'test', true)[0]]]);
  flexes.forEach(([name, message]) => {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/validate/reply', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + params.LINE_CHANNEL_ACCESS_TOKEN }, payload: JSON.stringify({ messages: [message] })
    });
    console.log(`${name}：${res.getResponseCode() === 200 ? '通過' : res.getContentText()}`);
  });
  console.log(`進階解卦：${paid.ok ? '成功' : '失敗'}，${paid.model}，${text.length} 字\n${text}`);
}
