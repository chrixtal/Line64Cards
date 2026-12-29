/**
 * 易靈子 - 六十四卦抽卡 LINE Bot v3
 *
 * LINE → Apps Script（本檔）→ OpenRouter 解卦 → 回傳卡片
 * 卡片、模板、參數、點數、紀錄都放在同一份 Google 試算表
 */

// 版本紀錄，最新的放最上面；/版本 指令、卡片頁尾與健康檢查都讀這裡。
// 代號取自《易經》大象傳：新功能換一卦，只修正錯誤（第三碼）沿用原代號。
const RELEASES = [
  { version: '3.3.0', date: '2026-12-29', hexagram: '咸', codename: '山上有澤', meaning: '山澤通氣，彼此感應',
    notes: ['抽完卡可以按「想多聊聊這張卡」，找慧敏繼續聊'] },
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
  POINTS:      'UserPoints'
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
  PAID_REPLY_MAX_CHARS: 500,  // 進階版 AI 回應字數上限
  FREE_DAILY:           3,    // 每日免費抽卡次數
  PAID_PER_READ:        1,    // 進階占卜消耗點數
  COFFEE_PRICE:         50,   // 一杯咖啡價格（新台幣）
  LUNCH_PRICE:          150,  // 一頓午餐價格（新台幣）
  FREE_MAX_TOKENS:      900,  // 免費版 AI max_tokens
  PAID_MAX_TOKENS:      2000  // 進階版 AI max_tokens（reasoning 模型需要更大空間）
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

/** 顯示用短名：「諸葛孔明 (Zhuge Liang) - 臥龍先生」→「諸葛孔明」、「Gandalf (甘道夫)」→「甘道夫」 */
function shortName(fullName) {
  const head  = String(fullName).split(' - ')[0].trim();
  const inner = (head.match(/[(（]([^)）]+)[)）]/) || [])[1] || '';
  if (/[\u4e00-\u9fff]/.test(inner)) return inner.trim();
  return head.replace(/\s*[(（][^)）]*[)）]/g, '').trim() || fullName;
}

function getDefaultEmoji(name) {
  if (!name) return '🔮';
  const map = {
    'Daenerys': '🐉', 'Sherlock': '🔍', 'Gandalf': '🧙‍♂️',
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
    case '聊聊':
      send(ctx, [generateChatMessage(ctx, cmd.arg, params)], text, '聊聊', params);
      return;
    case '說明':
      send(ctx, [withQuickReply(generateHelpMessage(params, false))], text, '說明', params);
      return;
    case '進階':
      handleDivination(ctx, text, cmd.arg, 'paid', agents, params);
      return;
    case '抽卡':
      handleDivination(ctx, text, cmd.arg, 'free', agents, params);
      return;
  }
}

// 指令別名 → 統一名稱
const COMMANDS = {
  '召喚': '召喚', '設定': '召喚', '選擇': '選擇',
  '抽卡': '抽卡', '進階占卜': '進階', '進階': '進階',
  '點數': '點數', '捐獻': '點數', '付費': '點數', '儲值': '點數',
  '歡樂模式': '歡樂模式', '歡樂': '歡樂模式', '標準模式': '標準模式', '標準': '標準模式', '模式': '模式',
  '聊聊': '聊聊',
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
      text: isPaid
        ? '🌟 進階占卜會給你完整的方向指引與行動建議！\n\n請輸入：「/進階 你的問題」\n例如：/進階 我是否應該換工作？'
        : `${agent.emoji} ${agent.name} 靜候你的心問⋯\n\n請誠心一問，再輸入：\n「/抽卡 你想問的事」\n\n例如：/抽卡 我近期的事業運如何？`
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

  const templates = getFlexTemplates();
  const flex = (isPaid && renderFlexCardWithInterpretation('paid_template', card, question, agent, text, templates, footnote))
            || renderFlexCardWithInterpretation('card_template', card, question, agent, text, templates, footnote);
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

  logToSheet(ctx.userId, ctx.groupId, isPaid ? '抽卡-進階' : '抽卡-免費', question, isPaid ? '進階' : '抽卡',
    card.卦名, card.正逆位,
    `${charged ? (useFree ? '免費次數' : '點數') + '已扣，剩 ' + remaining : '未扣'} | ` +
    `解讀:${ai.ok ? '成功' : '失敗'} 送達:${delivered ? '成功' : '失敗'} | ${text.substring(0, 150)}`, ai.model);
}


// ═══════════════════════════════════════════════════════
// AI 解讀
// ═══════════════════════════════════════════════════════

/**
 * 取得 AI 解讀。回傳 { ok, text, model }。
 * 依序嘗試各模型：忙線、下架、空白回答或非中文回答都換下一個。
 */
function getAIInterpretation(question, card, agent, mode, params, isFun) {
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

請用台灣慣用的繁體中文，以角色口吻給出完整進階解讀，限制 ${params.PAID_REPLY_MAX_CHARS} 字以內。
必須包含以下四個段落（用換行分隔，每段加小標題 emoji）：
🔮 卦象解析：引用爻辭或象徵，說明此卦核心訊息
🧭 方向指引：針對提問給出 2-3 個具體行動建議
🌱 正向鼓勵：以角色身份給予心靈支持，幫助化解困境心態
⚠️ 注意事項：列出 1-2 項此時應迴避的行為或思維

禁用 Markdown，可加 emoji，語氣保持角色人設。
只輸出解卦內容，不要說明思考過程。涉及健康、法律或投資時，提醒對方請教專業人士，不要斷言結果。
`;

  // 歡樂模式只用 FREE_MODELS；標準模式有 Gemini 金鑰時優先用 Gemini，失敗才退回免費模型
  const models  = (params.GEMINI_API_KEY && !isFun ? [params.GEMINI_MODEL || 'gemini-3.1-flash-lite'] : [])
    .concat(agent.model, params.FREE_MODELS).filter((m, i, all) => m && all.indexOf(m) === i);
  const started = Date.now();

  for (let round = 0; round < AI_ROUNDS; round++) {
    if (round > 0) Utilities.sleep(1500);
    for (const model of models) {
      if (Date.now() - started > AI_TIME_BUDGET_MS) return { ok: false, text: '', model };
      const result = askModel(model, agent.personality, isPaid ? paidPrompt : freePrompt,
        isPaid ? params.PAID_MAX_TOKENS : params.FREE_MAX_TOKENS, isPaid ? 0.75 : 0.85, params);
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

function cleanAIText(content) {
  return String(content || '')
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .substring(0, 1800);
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
    '想知道近期運勢？輸入「/抽卡 我最近的運勢」',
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
          `📌 常用指令：\n/召喚 - 選擇智者\n/抽卡 問題 - 免費占卜\n/進階 問題 - 完整解析\n/點數 - 查看點數`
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
          text: `💡 開始你的占卜之旅：\n\n• /抽卡 問題（每日免費 ${params.FREE_DAILY} 次）\n• /進階 問題（完整指引，每次 ${params.PAID_PER_READ} 點）\n• /紀錄（最近抽過的卦）\n• /點數（查看餘額）`,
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
    items: [['🎴 抽卡', '/抽卡'], ['📜 紀錄', '/紀錄'], ['🏛️ 換智者', '/召喚'], ['🎛️ 模式', '/模式'], ['🌟 點數', '/點數'], ['❓ 說明', '/說明']]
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
      items: [isFun ? ['🔮 標準模式', '/標準模式'] : ['😄 歡樂模式', '/歡樂模式'], ['🎴 抽卡', '/抽卡']]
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
    type: 'button', style: 'secondary', height: 'sm',
    action: { type: 'message', label: '想多聊聊這張卡', text: `/聊聊 ${card.卦名} ${card.正逆位}` }
  });
}

/** 連結會打開對方聊天室並預填一句話，由用戶自己按送出；不會帶上他原本問的問題 */
function generateChatMessage(ctx, arg, params) {
  const id = chatBotId(params);
  if (ctx.groupId) return { type: 'text', text: '想多聊聊的話，請私訊我抽卡，再按卡片上的按鈕。' };
  if (!id) return withQuickReply({ type: 'text', text: '聊聊功能還沒開放，可以先再抽一張卡。' });
  const name  = params.CHAT_BOT_NAME || '慧敏';
  const card  = String(arg || '').replace(/\s+/g, ' ').trim().substring(0, 20);
  const draft = card ? `我剛在易靈子抽到「${card}」，想聊聊這張卡。` : '我從易靈子過來，想找你聊聊。';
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
            text: `${name}是另一位 AI 聊天夥伴，會陪你慢慢聊。\n\n按下後會打開${name}的聊天室，並幫你填好第一句話，送出前可以修改。你剛才問的問題不會自動帶過去。` }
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
      items: [['🎴 抽卡', '/抽卡'], ['❓ 說明', '/說明']]
        .map(([label, text]) => ({ type: 'action', action: { type: 'message', label, text } }))
    }
  };
}

function generateHelpMessage(params, isWelcome) {
  return {
    type: 'text',
    text: (isWelcome ? '🔮 歡迎來到易靈子！先用「/召喚」選一位智者，再把心裡的問題交給六十四卦。\n\n' : '📌 易靈子使用說明\n\n') +
          `/召喚　選擇智者\n/抽卡 問題　簡短解讀，每日免費 ${params.FREE_DAILY} 次\n` +
          `/進階 問題　完整解讀，每次 ${params.PAID_PER_READ} 點\n/紀錄　最近 5 次抽卡\n/歡樂模式　只用免費模型\n/標準模式　優先用較穩定的模型\n/點數　查看餘額\n/版本　更新紀錄\n\n` +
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
  return {
    type: 'text',
    text: '📜 最近抽過的卦\n\n' + rows.map(r =>
      `${Utilities.formatDate(new Date(r[0]), 'Asia/Taipei', 'MM/dd HH:mm')}　${r[6]}（${r[7]}）\n${String(r[4]).substring(0, 40)}`
    ).join('\n\n')
  };
}


// ═══════════════════════════════════════════════════════
// FlexTemplate 工作表讀取與渲染
// ═══════════════════════════════════════════════════════

/**
 * 從 FlexTemplate 工作表讀取所有模板
 * 欄位：Flex_Name | FlexDescribe | Timetag | card_template
 * 回傳 Map：{ [Flex_Name]: templateJsonString }
 */
function getFlexTemplates() {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.FLEX);
    if (!sheet) {
      logToSheet('System', '', 'FlexTemplate', '', '', '', '', 'FlexTemplate 工作表不存在', 'none');
      return {};
    }

    const data      = sheet.getDataRange().getValues();
    const templates = {};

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
    return {};
  }
}


/**
 * 將 Flex 模板替換佔位符後，把 AI 解析文字注入 footer 上方的 box
 * 佔位符 (interpretation) 代表 AI 解析文字區塊
 * 若模板內沒有 (interpretation)，則自動在 footer 前插入一個文字 box
 */
function renderFlexCardWithInterpretation(templateName, card, question, agent, interpretation, templates, footnote) {
  try {
    const raw = templates[templateName];
    if (!raw) return null;

    // 值要先跳脫引號與換行，否則會弄壞 JSON
    const values = {
      '(image)': card.圖片URL, '(number)': card.序號, '(hexagram)': card.卦名, '(symbol)': card.象徵,
      '(P/N)': card.卦義, '(animal)': card.靈獸, '(question)': question, '(agent)': agent.name,
      '(emoji)': agent.emoji || '🔮', '(position)': card.正逆位, '(interpretation)': interpretation
    };
    const rendered = raw.replace(/\((?:image|number|hexagram|symbol|P\/N|animal|question|agent|emoji|position|interpretation)\)/g,
      key => JSON.stringify(String(values[key] || '')).slice(1, -1));

    const bubble = JSON.parse(rendered);

    // 若模板內沒有 (interpretation) 佔位符，自動在 footer 前插入解析區塊
    if (!raw.includes('(interpretation)')) {
      const interpretBox = {
        type: 'box',
        layout: 'vertical',
        margin: 'lg',
        paddingAll: '16px',
        backgroundColor: '#F5F0FF',
        cornerRadius: '12px',
        contents: [
          {
            type: 'text',
            text: agent.emoji + ' ' + agent.name + '解卦',
            size: 'sm',
            color: '#7B4FBF',
            weight: 'bold'
          },
        ].concat(interpretationBlocks(interpretation))
      };

      // 插入到 body.contents 的最後
      if (bubble.body && Array.isArray(bubble.body.contents)) {
        bubble.body.contents.push(interpretBox);
      }
    }
    if (footnote && bubble.body && Array.isArray(bubble.body.contents)) {
      bubble.body.contents.push(
        { type: 'text', text: footnote, size: 'xxs', color: '#999999', align: 'end', wrap: true, margin: 'md' });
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


/** 把解讀拆成段落；emoji 開頭的短句當小標題加粗 */
function interpretationBlocks(text) {
  const blocks = [];
  String(text || '').split('\n').map(l => l.trim()).filter(Boolean).forEach(line => {
    const m = line.match(/^((?:🔮|🧭|🌱|⚠️?)\s*[^：:\n]{0,10})[：:]?\s*(.*)$/u);
    if (m) {
      blocks.push({ type: 'text', text: m[1].trim(), wrap: true, size: 'sm', weight: 'bold', color: '#2D1B69', margin: 'lg' });
      if (!m[2]) return;
      line = m[2];
    }
    blocks.push({ type: 'text', text: line, wrap: true, size: 'sm', color: '#333333', margin: 'sm', lineSpacing: '6px' });
  });
  return blocks.length ? blocks : [{ type: 'text', text: '（沒有內容）', size: 'sm' }];
}

function drawCard(params) {
  try {
    const sheet = book().getSheetByName(SHEET_NAMES.CARDS);
    const data  = sheet.getDataRange().getValues();

    if (data.length <= 1) throw new Error('64Cards 無有效資料');

    const row = data[Math.floor(Math.random() * (data.length - 1)) + 1];
    const imageUrl = row[12]?.startsWith('http')
      ? row[12]
      : 'https://raw.githubusercontent.com/chrixtal/Line64Cards/refs/heads/main/64Cards/404.png';
    const isPositive = Math.random() > 0.5;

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


