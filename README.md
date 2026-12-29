# 易靈子：六十四卦抽卡 LINE 機器人

選一位智者，問一個問題，抽一張卦。易靈子從六十四卦隨機抽出一張卡片，交給 AI 用智者的口吻解讀。

> 占卜僅供娛樂與自我反思，不能取代醫療、法律或投資建議。

## 功能

| 指令 | 作用 |
|---|---|
| `/召喚` | 選擇智者，每位的解卦口吻不同 |
| `/抽卡` | 今日運勢。每人每天一張，不扣次數；當天再問會看到同一張 |
| `/抽卡 問題` | 簡短解讀，每日免費 3 次（次數可調） |
| `/進階 問題` | 完整解讀：卦象、行動建議、鼓勵、注意事項，每次 1 點 |
| `/紀錄` | 最近 5 次抽卡，只在一對一聊天提供 |
| `/圖鑑` | 已收集的六十四卦 |
| `/歡樂模式` | 只用免費模型 |
| `/標準模式` | 有設定 Gemini 金鑰時優先用 Gemini，失敗才用免費模型（預設） |
| `/模式` | 查看目前模式 |
| `/點數` | 查看餘額 |
| `/聊聊` | 介紹另一位聊天機器人並附連結；要填 `CHAT_BOT_ID` 才會開放 |
| `/版本` | 目前版本、代號與更新紀錄 |
| `/說明` | 指令一覽 |

每張卡最下面會標出目前模式、實際使用的模型和版本代號。

一對一聊天可以省略斜線。群組裡只回應斜線指令，不插話。

## 架構

```
LINE → Google Apps Script → AI（OpenRouter，或直連 Gemini）
              ↕
        Google 試算表（卡片、卡片模板、參數、點數、紀錄）
```

不需要主機。改參數、模型或自訂卡片版型只要改試算表，不用重新部署。

## 設計重點

- **AI 會失敗，流程不能跟著失敗**：依序嘗試多個模型，忙線、下架、空白或外露英文思考過程的回答都會換下一個。
- **先送達才扣點**：順序固定是「解讀成功 → LINE 送達 → 扣次數或點數」。
- **卡片被退件就改送文字**：LINE 拒收卡片時，用戶仍會收到純文字結果。
- **省推播則數**：等待時顯示動畫，結果用回覆送出，逾時才用推播。
- **防公式注入**：用戶輸入寫進試算表前會先處理，不會被當成公式執行。
- **求助訊號優先**：偵測到自傷相關字句時不占卜，改提供求助專線，且不記錄內容。

## 安裝

1. 建立 Google 試算表，準備下列分頁。
2. 在試算表開啟「擴充功能 → Apps Script」，貼上 `apps-script/Bot.gs` 和 `Config.example.gs`，填入試算表 ID。
3. 部署為網頁應用程式：執行身分「我」，存取權「任何人」。
4. 把部署網址填到 LINE Developers 的 Webhook URL，並開啟 Use webhook。
5. 在編輯器執行 `selfCheck`，用 LINE 的檢查功能確認卡片格式（不會發送訊息），並試跑一次進階解卦。
6. 用瀏覽器開部署網址，看到 `version` 就代表上線成功。

**試算表含有金鑰，分享權限請設為「限制」。**

| 分頁 | 欄位 |
|---|---|
| `Parameters` | A 欄名稱、B 欄值，見下表 |
| `64Cards` | 卦序、卦名、卦象、靈獸、象徵、正位寓意、逆位寓意…，M 欄為圖片網址 |
| `FlexTemplate` | 選填。版型已內建在程式；要自訂時，A 欄填 `card_luxe`、`paid_luxe` 或 `fortune_luxe`，D 欄放 JSON |
| `UserPoints` | userId、points、freeTodayUsed、freeDate |
| `UserPreferences` | UserId、PreferredAgent、LastUpdated、displayName、pictureUrl、statusMessage、language、mode（`fun` 為歡樂模式） |
| `Journey` | 今日運勢、連續天數、圖鑑，由程式自動建立 |
| `Logs` | 執行紀錄，由程式寫入 |

| 參數 | 說明 |
|---|---|
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE 頻道權杖 |
| `OPENROUTER_API_KEY` | OpenRouter 金鑰 |
| `FREE_MODELS` | 模型清單，逗號分隔，依序嘗試 |
| `GEMINI_API_KEY` | 選填。填了就優先直連 Gemini，比免費模型穩定，會產生費用 |
| `GEMINI_MODEL` | 選填，預設 `gemini-3.1-flash-lite` |
| `STREAK_REWARD` | 每連續 7 天看今日運勢送幾點，預設 1，填 0 就不送 |
| `FREE_DAILY`、`PAID_PER_READ` | 每日免費次數、進階占卜點數 |
| `PAID_REPLY_MAX_CHARS`、`PAID_MAX_TOKENS` | 進階解卦的字數上限與模型輸出上限，建議 1000、3500 |
| `AI_AGENT_1_NAME`、`_PERSONALITY`、`_EMOJI`、`_PORTRAIT`、`_Intro` | 智者設定，編號 1 到 10 |
| `PAYMENT_URL` | 選填。沒填就不顯示儲值方案 |
| `CHAT_BOT_ID`、`CHAT_BOT_NAME` | 選填。另一個 LINE 聊天機器人的 ID（含 @）與名稱（預設慧敏）。有填 ID，抽完卡才會出現「想多聊聊這張卡」 |

## 測試

```
node tests/bot.test.js
```

用模擬的 LINE、試算表與 AI 執行，不需要金鑰。

## 已知限制

- Apps Script 讀不到 LINE 的簽章標頭，無法驗證訊息確實來自 LINE。
- 免費模型仍可能全部忙線；這時會保留卦義，並且不扣次數。
- 根目錄的 `app.py` 是 2025 年的 Render 試作，目前沒有使用。

## 版本

目前版本：**v3.3.0「賁・山下有火」**。每個版本以一卦為代號，完整內容見 [更新紀錄](CHANGELOG.md)。
