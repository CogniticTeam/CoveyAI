<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" width="72" alt="Covey 標誌">
</picture>

# Covey

能聊天，也能在你的檔案裡動手做事的 AI 助理，每一步都看得見。

[**下載 macOS 和 Windows 版**](https://cogniticteam.com/products/tora/#download) · [iPhone 和 iPad](https://apps.apple.com/app/id6835101484) · [網頁版](https://cogniticteam.com/tochat/) · [更新日誌](https://cogniticteam.com/changelog/)

[English](README.md) · [简体中文](README.zh-CN.md) · **繁體中文**

</div>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-zh-TW-dark.webp">
  <img src="docs/images/task-zh-TW-light.webp" alt="Covey 桌面版完成任務後的畫面：修復說明和變更的檔案清單">
</picture>
</p>

日常提問和電腦上的實際工作，都可以交給 Covey。說清楚要做什麼，它會閱讀專案、修改檔案、執行指令和測試，最後列出變更。你可以登入 Covey 帳號使用官方模型，也可以接入自己已有的模型服務。

## 能做什麼

- **在你的資料夾裡工作。** 閱讀程式碼和文件，修改檔案，在你選定的資料夾裡執行指令。變更的檔案會列出來，可以逐行檢視。
- **動手之前先問你。** 修改檔案、執行指令是否需要核准，由你決定。收到請求時，也可以直接告訴它換個做法。
- **可以退回去。** 變更檔案之前會儲存檢查點，隨時能把資料夾還原到之前的狀態。
- **模型由你選。** 可以用自己的金鑰接入 OpenAI、Anthropic、Gemini、DeepSeek、OpenRouter 等服務，可以使用 ChatGPT 訂閱，也可以透過 Ollama、LM Studio 或 vLLM 使用本機模型。
- **按你的習慣做事。** 把做法寫成技能，安裝外掛，或透過 MCP 伺服器連接其他工具。
- **處理辦公檔案。** 可以建立、讀取和修改 Word、Excel 和 PowerPoint 檔案，並在對話旁邊預覽。
- **查資料並註明來源。** 深度研究會多輪搜尋和閱讀網頁，再寫成報告，引用的都是讀過的網頁。
- **按排程執行。** 設定定期任務，有空時再看結果。
- **經你允許後操作 Mac。** Covey 可以在其他應用程式裡點按和輸入。每個應用程式個別核准，隨時可以停止。

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/approve-zh-TW-dark.webp">
        <img src="docs/images/approve-zh-TW-light.webp" alt="執行指令之前的核准請求">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/covey-zh-TW-dark.webp">
        <img src="docs/images/covey-zh-TW-light.webp" alt="Covey 把會議記錄整理成行動項目表格">
      </picture>
    </td>
  </tr>
  <tr>
    <td>Corvo 模式用於建置和寫程式。圖中的指令正在等你核准。</td>
    <td>Covey 模式用於聊天和日常工作。在側邊欄頂部切換模式。</td>
  </tr>
</table>

<sub>截圖是真實介面，對話內容為範例。</sub>

## 在哪裡用

| | 功能 | 需求 |
|---|---|---|
| **桌面版** | 完整功能：聊天、檔案、終端機、瀏覽器、自動化 | macOS 13 以上（Apple 晶片或 Intel），或 64 位元 Windows 10、11 |
| **iPhone 和 iPad** | 使用官方模型聊天、語音輸入、圖片和檔案、圖像生成 | iOS 或 iPadOS 26。中國大陸 App Store 尚未上架 |
| **網頁版** | 在瀏覽器裡聊天，無需安裝 | 較新的瀏覽器 |
| **命令列** | 在終端機裡使用同一個引擎 | Node.js，從本儲存庫執行 |

使用同一個帳號，方案和額度會在各裝置間保持一致。聊天記錄只保存在各自的裝置上。

Windows 安裝程式尚未簽署，指令沙箱和電腦操作功能也尚不支援 Windows，詳見 [Windows 版說明](https://cogniticteam.com/products/tora/#windows)。

## 從原始碼執行

需要 Git 和 [Node.js 24](https://nodejs.org/)。

```bash
git clone https://github.com/CogniticTeam/CoveyAI.git
cd CoveyAI
npm ci
npm ci --prefix packages/desktop/frontend
npm run build:ui -w @tora/desktop
npm start
```

第一次執行 `npm start` 會下載 Electron，可能需要幾分鐘。桌面版開啟後需要登入 Covey 帳號。

### 命令列

命令列不需要 Covey 帳號。設定精靈會詢問模型服務並測試連線：

```bash
npm run covey -- config
npm run covey
```

要在其他專案裡使用，請在那個資料夾裡執行進入點檔案：

```bash
cd /path/to/your/project
node /path/to/CoveyAI/packages/cli/src/index.js
```

> [!WARNING]
> 互動式工作階段在修改檔案或執行指令前會先問你。`npm run covey -- "修好測試"` 這樣的一次性任務預設**不會**詢問。加上 `--permission explore` 可以限制為唯讀。

更多指令和設定見[命令列指南](docs/guide/cli.zh-CN.md)（簡體中文）。

### iPhone 和 iPad

需要一台裝有 Xcode 27.1 或更新版本的 Mac。

```bash
bash ios/prepare-qq-sdk.sh
open ios/Covey.xcodeproj
```

第一條指令下載 QQ 登入 SDK，並用固定的檢查碼核對。然後在 Xcode 裡選擇模擬器，執行 `Covey` scheme。

## 架構

桌面版會在你的電腦上啟動一個小型服務，只能透過 `127.0.0.1` 存取。智慧代理引擎在這個服務裡執行，介面與它通訊。使用自訂模型時，請求從你的電腦直接送往該模型服務；使用官方模型時，請求經過 Covey 帳號服務。

| 目錄 | 內容 |
|---|---|
| [`packages/core`](packages/core) | 智慧代理引擎：模型協定、工具、權限、上下文、檢查點。沒有 npm 相依套件 |
| [`packages/desktop`](packages/desktop) | Electron 應用程式，介面在 `frontend`，使用 React 和 Vite |
| [`packages/cli`](packages/cli) | 命令列 |
| [`packages/auth-worker`](packages/auth-worker) | 帳號服務：登入、方案、官方模型。線上執行的是更新的版本，不包含在這裡 |
| [`ios`](ios) | SwiftUI 應用程式 |
| [`scripts`](scripts) | 測試、檢查和封裝 |
| [`docs`](docs) | 使用指南和設計說明 |

官網和網頁版聊天介面單獨維護，不在本儲存庫中。

**關於 `tora` 這個名字。** Covey 以前叫 Tora。`@tora/core` 等套件名稱、`~/.tora` 資料目錄、`TORA_*` 環境變數和 `TORA.md` 沿用舊名，已有的安裝和資料才能繼續使用。

## 文件

以下文件為簡體中文。

- [命令列指南](docs/guide/cli.zh-CN.md)：設定、指令、權限
- [擴充 Covey](docs/guide/extending.zh-CN.md)：專案指示、斜線指令、鉤子、MCP、自訂工具、語言服務
- [外掛](docs/desktop-plugins.md)：安裝和編寫外掛
- [iOS 說明](ios/README.md)：行為、測試和限制

## 說明與意見回饋

- **使用問題**：[Discussions](https://github.com/CogniticTeam/CoveyAI/discussions)
- **回報故障、提出建議**：[提交 Issue](https://github.com/CogniticTeam/CoveyAI/issues/new/choose)
- **帳號和訂閱**：[support@cogniticteam.com](mailto:support@cogniticteam.com)
- **服務狀態**：[api.cogniticteam.com](https://api.cogniticteam.com/)

想貢獻程式碼或文件，請先閱讀[貢獻指南](CONTRIBUTING.zh-CN.md)（簡體中文）。

## 回報安全問題

請不要公開提交 Issue。寄信到 [support@cogniticteam.com](mailto:support@cogniticteam.com)，主旨註明「安全」，寫明受影響的版本和重現步驟。請不要附上密碼、金鑰或他人的資料。

## 致謝

桌面版介面最初複製自 [AgentScope](https://github.com/agentscope-ai/agentscope) 的網頁介面，該專案採用 Apache-2.0 授權。

## 授權條款

本儲存庫採用 [GNU Affero General Public License v3.0](LICENSE)。
