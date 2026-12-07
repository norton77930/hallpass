<p align="center">
  <img src="docs/logo.svg" width="64" height="64" alt="Hallpass logo">
</p>

<h1 align="center">Hallpass</h1>

<h3 align="center">你的 coding agent，點下去之前會先問你。</h3>

<p align="center">
  任何 MCP agent，用你自己的 Chrome 和登入狀態，每個網站、每個動作都由你放行，<br>
  而且隨時可以把分頁拿回來。
</p>

<p align="center">
  <img src="docs/media/readme-hero-zh-TW.gif" width="100%"
    alt="coding agent 準備在 Chrome 裡動手：側欄跳出同意卡片，按下「只允許這一次」後頁面出現「在這個分頁工作中」的角落卡片與頁面邊緣的光暈，再按下停止就結束動作">
</p>

<p align="center"><sub>這是真實的擴充功能錄影：agent 先等同意卡片，「只允許這一次」放行一個動作，按停止就結束。</sub></p>

<table align="center">
  <tr>
    <td align="center" width="220"><h2>37</h2>個瀏覽器工具<br><sub>讀取、點擊、輸入、上傳、錄影</sub></td>
    <td align="center" width="220"><h2>任何</h2>stdio MCP agent<br><sub>Claude Code、Codex、Cursor、Claude Desktop…</sub></td>
    <td align="center" width="220"><h2>0</h2>個伺服器、0 遙測<br><sub>一切都留在你的電腦上</sub></td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/norton77930/hallpass/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/norton77930/hallpass/ci.yml?branch=main&style=flat-square&labelColor=16181d&label=CI" alt="CI"></a>
  <a href="https://github.com/norton77930/hallpass/releases/latest"><img src="https://img.shields.io/github/v/release/norton77930/hallpass?style=flat-square&labelColor=16181d" alt="最新版本"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-2ea44f?style=flat-square&labelColor=16181d" alt="Apache-2.0 授權"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-2ea44f?style=flat-square&labelColor=16181d" alt="平台：Windows、Linux、macOS">
</p>

<p align="center">

<sub>支援 Windows 11、Linux 和 macOS，適用 Google Chrome、Chromium、Microsoft Edge 和 Brave。驗收測試在 Windows 的 Google Chrome 上執行；Brave 已註冊但尚未實機驗證（[issue #2](../../issues/2)）。Apache-2.0 授權。</sub>

</p>

<p align="center">
  <a href="#安裝"><b>安裝</b></a> · <a href="#每次點擊前都先問你">同意如何運作</a> · <a href="#從側欄直接問">側欄</a> · <a href="#與其他產品的差異">比較</a> · <a href="README.md">English</a>
</p>

## 每次點擊前都先問你

<p align="center">
  <img src="docs/media/readme-consent-zh-TW.gif" width="100%"
    alt="側欄的同意卡片按下「這個網站一律允許」，接著設定頁列出三個網站與它們的模式：詢問、依計畫進行、略過檢查">
</p>

讀取不必問。在一個網站上第一次點擊、輸入或換頁時，Chrome 側欄會跳出同意卡片，agent 就停下來等你。
你可以選「只允許這一次」、「這個網站一律允許」或「拒絕」，之後再決定要多信任這個網站：

| 網站模式 | 意思 |
| --- | --- |
| **ask**（預設） | 每個會改變頁面的動作都跳出同意卡片 |
| **follow-a-plan** | 多步驟的 `browser_batch` 以一份計畫一次核准；單一動作照樣問 |
| **skip-checks** | 這個網站上什麼都不問；清單裡會標上警告 |

有帳號的網站請保持 **ask**；銀行、醫療這類網站不該放在 **skip-checks**。工作階段的網站計畫、在 agent
自己的 client 裡回答、診斷、上傳、下載、表單值和對話框，見[同意機制參考](docs/usage.md#consent)（英文）。

## 隨時停止 把分頁拿回來

<p align="center">
  <img src="docs/media/readme-stop-zh-TW.gif" width="100%"
    alt="按下頁面角落卡片上的停止，agent 的動作結束，卡片顯示已停止與繼續；接著在工作階段卡片按「拿回分頁」，分頁交還給你，Hallpass 分頁群組消失">
</p>

- **結束工作階段**：結束整個工作階段，並告訴 agent 是你停下的。
- **中斷這一步**：只結束正在進行的那一步，工作階段繼續。
- **拿回分頁**：把所有分頁交還給你，工作階段仍然繼續。
- 頁面上的角落卡片有自己的**停止**。只有你親手按才算數，網頁按不到。

## 從側欄直接問

<p align="center">
  <img src="docs/media/016-panel-zh-TW-light.png" width="420"
    alt="側欄：一張提問卡片、「已連線 · 2 個工作階段」狀態列，以及兩張以專案資料夾命名的工作階段卡片，一張在等你、一張閒置，各有自己的顏色條">
</p>

側欄的**對話**分頁讓你和 **Usher**（只能用瀏覽器的 agent）談你正在看的頁面。

- **鎖定只能用瀏覽器工具。** 沒有檔案、沒有 shell、自己也不能上網抓取；Hallpass 無法確認鎖定時就不啟動 Usher。
- **只下載一次，要你同意。** 約 19 MB，釘住版本並比對雜湊、不執行安裝腳本；你同意之前不會下載任何東西。
- **用你自己的供應商金鑰。** Usher 用你登入的供應商的模型；Hallpass 不會要求或儲存金鑰。
- **目前只支援 Windows。** Linux 和 macOS 上，你的 coding agent 仍可透過 MCP 使用瀏覽器。

對話怎麼運作見[側欄對話](docs/usage.md#side-panel-conversations)，常駐的決定在[設定頁](docs/usage.md#the-settings-page)（皆為英文）。

## 與其他產品的差異

| | **Hallpass** | Claude in Chrome | BrowserMCP | playwright-mcp | chrome-devtools-mcp |
| --- | --- | --- | --- | --- | --- |
| 你平常用的 Chrome 與登入狀態 | 是 | 是 | 是（你真正的 profile） | 有自己的持久 profile；擴充功能模式可連到執行中的 Chrome | 自己啟動 Chrome；也能連到執行中的 Chrome |
| 服務哪些 agent | 任何 stdio MCP client | 只限 Claude：自己的側欄、Claude Code、Claude Desktop 和 Cowork | 任何 MCP client | 任何 MCP client | 任何 MCP client |
| 帳號或方案 | 不需要 | 付費 Anthropic 方案（Pro、Max、Ultra、Team、Enterprise）；不能用 API 金鑰 | 未說明 | 未說明 | 未說明 |
| 逐網站、逐動作詢問 | 是：ask / follow-a-plan / skip-checks，卡片在側欄 | 是：每個動作問或在某網站一律允許；模式有 manual、auto、skip（側欄預設 auto） | 配對時按一次允許，之後不再問 | 未說明 | 未說明 |
| 從瀏覽器停止並拿回分頁 | 是 | 未說明 | 是 | 未說明 | 未說明 |

<sub>依各產品的公開文件比較，日期 2026-12-07。歡迎用 issue 指正。</sub>

其他 MCP server 給 agent 的是「一個瀏覽器」：BrowserMCP 給的是你自己的瀏覽器，配對時按一次允許，並有停止鈕。
Claude in Chrome 會逐動作詢問，但只服務 Claude，且需要付費的 Anthropic 方案。Hallpass 對任何 stdio MCP agent
都逐網站、逐動作詢問，而且不需要帳號。背後的設計見 [docs/design-notes.md](docs/design-notes.md)（英文）。

40 秒看完整個概念：

https://github.com/user-attachments/assets/1b5ecdb0-83f3-4b31-84c9-27f6fce0ea9a

## 安裝

需要 **Node.js 24 或更新版本**（`node -v`）和 Chrome。一切都不離開你的電腦：agent 透過 stdio 連到本機的 MCP server，
server 連到 Chrome 啟動的 relay，relay 再連到擴充功能。

1. 從[最新版本](../../releases/latest)下載 `hallpass-<版本>.zip`，解壓縮到之後不會搬動的資料夾（路徑會寫進登錄檔），
   例如 `D:\hallpass\`。發行版由本儲存庫自己的 workflow 從標記的 commit 建置；zip 旁有
   `hallpass-<版本>.zip.sha256`，`Get-FileHash .\hallpass-<版本>.zip`（或 `sha256sum -c`）印出的雜湊必須相同。
   用 GitHub CLI 時，`gh attestation verify hallpass-<版本>.zip -R norton77930/hallpass` 可檢查建置來源。
2. 在那個資料夾執行安裝程式（不需要系統管理員權限；它把原生主機登錄在 `HKCU`，並寫入 `%LOCALAPPDATA%\hallpass\`）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```
3. 載入擴充功能：開啟 `chrome://extensions`，打開**開發人員模式**，按**載入未封裝項目**，選 zip 裡的 `extension\` 資料夾。
   擴充功能名稱是 **Hallpass**，ID 是 `adgpccmmbgnchnphfaoabfflfcepbopd`（由 manifest 裡的 key 固定，
   原生主機只接受這個 ID）。把它釘選到工具列。
4. 把 MCP server 加到你的 client。安裝程式會印出定義並複製到剪貼簿。Claude Code：
   ```powershell
   claude mcp add hallpass --scope user -- node "D:\hallpass\host\mcp-server.js"
   ```
   Claude Desktop、Codex CLI、Cursor 和 CodeBuddy 各自把 MCP 設定放在哪裡、要貼什麼，見 zip 裡的 `README.md`。

**Linux 和 macOS**：解壓縮到不會搬動的地方，先啟動一次瀏覽器（讓它的 profile 資料夾存在），再執行 `sh ./install.sh`（不需要 sudo）。
它把主機寫入 `~/.local/share/hallpass/`（Linux，或 `$XDG_DATA_HOME`）或 `~/Library/Application Support/hallpass/`（macOS），
並在每個已安裝瀏覽器自己的 `NativeMessagingHosts` 資料夾寫入主機 manifest。步驟 3 和 4 相同；安裝程式會印出要給 client 的路徑。
`sh ./uninstall.sh` 可移除（`--purge` 會一併移除你的上傳資料夾清單）。

<details>
<summary><b>從原始碼安裝</b>（不用 zip）</summary>

```powershell
git clone https://github.com/norton77930/hallpass.git
cd hallpass
npm install
npx tsc -b
npm run build                 # apps\extension\dist\agent
npm run agent-host:install    # registers the host pointing at this checkout (any platform)
claude mcp add hallpass --scope user -- node "<checkout>\packages\agent-host\dist\mcp-server.js"
```

把 `apps\extension\dist\agent` 載入成未封裝的擴充功能。重新建置後請重新載入擴充功能；主機不必重新安裝。

</details>

## 第一次使用

1. 開著 Chrome，對你的 agent 說：*「用 hallpass 開 https://en.wikipedia.org，告訴我網頁標題。」*
   如果它還沒有 Hallpass，側欄會顯示 **No agent is connected to this browser**，並有 **Copy MCP setup** 可貼進你的 AI 工具。
2. 第一次呼叫工具時，側欄會出現**配對卡片**（點工具列圖示或按 Alt+A）：「Claude Code wants to connect to this browser」。
   按允許即可；只需配對一次。
3. 第一個會**改變頁面**的動作會出現**同意卡片**：「Claude Code wants to click on wikipedia.org」。
   選「只允許這一次」、「這個網站一律允許」或「拒絕」。

分頁群組、工作階段卡片和角落卡片長什麼樣子，見[第一次使用的細節](docs/usage.md#first-use-in-detail)（英文）。

## 安全與隱私

**留在你電腦上的。** Hallpass 沒有伺服器、沒有帳號、沒有遙測。MCP server 與 relay 之間走 loopback TCP，
relay 與擴充功能之間走 Chrome native messaging，擴充功能本身不發任何網路請求。relay 記錄檔只記穩定代碼，不記頁面內容。

**會離開的。** 工具回給 agent 的內容（頁面文字、表單值、截圖）會進到你的 coding agent，再送到它使用的模型供應商。
Hallpass 會遮蔽密碼、hidden、一次性驗證碼與信用卡欄位；agent 讀到的其他內容，供應商都看得到。
側欄對話則送到你自己的供應商，Hallpass 不保存（見 [PRIVACY.md](PRIVACY.md)）。

**Prompt injection。** 網頁是不可信的輸入，可能試圖指揮讀到它的 agent。Hallpass 不偵測這件事，也不宣稱做得到；
它給你的是一個決定點。在 **ask** 模式下，每個會改變頁面的動作都要等你放行，所以允許之前請先看卡片。

發現漏洞？請依 [SECURITY.md](SECURITY.md) 私下回報。

## 工具

agent 在 Claude Code 裡看到的名稱是 `mcp__hallpass__<name>`。

<details>
<summary><b>全部 37 個工具</b></summary>

| 工具 | 功能 |
| --- | --- |
| `tabs_context` | 列出瀏覽器裡所有分頁，以及每個分頁由誰持有 |
| `tabs_create` / `tabs_close` | 在工作階段的群組裡開分頁；關閉它擁有的分頁 |
| `tabs_claim` / `tabs_release` | 把你的某個分頁納入工作階段；再交還 |
| `navigate` | 前往網址或上一頁／下一頁；頁面要求留下時就留下（`force` 可離開）；落到你沒決定過的網站會被回報，並在下一次呼叫時詢問 |
| `resize_window` | 調整持有某分頁的視窗大小；工作階段放手時還原 |
| `viewport` | 給分頁一個模擬的視窗大小以檢查版面；工作階段放手時清除；會替進行中的錄影加一格 |
| `read_page` / `get_page_text` / `find` | 附 ref 與欄位值的結構；可見文字；依描述找元素 |
| `screenshot` | 分頁的 PNG，可裁切成區域、以較小的 `scale` 擷取；回傳帶有可給 `upload_image` 用的 `imageId` |
| `click` / `right_click` / `double_click` / `triple_click` / `hover` / `drag` | 以真實輸入送出的指標動作；點擊後若讓分頁落到你沒決定過的網站，會被回報並在下一次呼叫時詢問 |
| `type` / `key` / `scroll` / `form_input` | 鍵盤、捲動與表單控制項 |
| `computer` | 當頁面結構無法描述目標時，在視窗座標上動作 |
| `browser_batch` | 一次呼叫在同一分頁執行多個步驟，follow-a-plan 下一次核准 |
| `wait` | 固定時間、頁面條件，或等下一個下載完成 |
| `downloads_context` | 這個工作階段造成的下載，含檔名與狀態 |
| `read_console` / `read_network` / `evaluate` | 診斷；在沒有授權的網站上會先問你 |
| `file_upload` | 把你的檔案放進檔案輸入欄；在允許目錄之外的檔案會先問你（只這個檔案一次／這個目錄以後都允許／拒絕）；側欄對話中只上傳該對話附加的檔案 |
| `upload_image` | 把工作階段擷取的截圖放進檔案輸入欄或拖放目標 |
| `propose_sites` | 提出任務會用到的網站；擁有者在側欄一次核准，僅限這個工作階段 |
| `gif_recorder` | 開始、停止、匯出或清除工作階段的錄影 |
| `dialog` | 接受或關閉 alert、confirm、prompt |
| `list_browsers` / `select_browser` | 列出執行 Hallpass 的瀏覽器；多個連線時用 id 選一個（會替該 agent 記住；配對仍在那個瀏覽器裡詢問） |
| `request_browser_choice` | 請你從瀏覽器裡選：每個側欄都問「要讓這個瀏覽器給 … 用嗎？」，第一個按確認的就選定；最多等 2 分鐘 |

</details>

## 已知限制

- 側欄對話目前只支援 Windows。Linux 和 macOS 上的 agent 透過 MCP 使用瀏覽器。
- macOS 依照各瀏覽器公開的資料夾位置實作，尚未在 Mac 上實機驗證。
- Brave 已註冊但未實機驗證（[issue #2](../../issues/2)）。
- 好幾個瀏覽器都執行 Hallpass 時，agent 會問你要用哪一個，每個瀏覽器各自保留自己的同意。
  細節見[多個瀏覽器](docs/usage.md#more-than-one-browser)（英文）。
- 不偵測 prompt injection；同意卡片就是決定點。

## 測試

```powershell
npm run typecheck
npm test                 # unit + panel tests
npm run test:contract    # contract tests on the built artifacts
```

這三項在 CI 上執行。另有兩組測試需要真的 Chrome，發行前在本機執行，見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 貢獻

歡迎 issue 與 PR。[CONTRIBUTING.md](CONTRIBUTING.md) 說明建置、測試、「失敗兩次就停」的規則與 clean-room 邊界；
[SECURITY.md](SECURITY.md) 說明如何私下回報漏洞。每個功能背後的規格在 [specs/](specs/)。
中文維護者手冊與 QA 試用指南：[docs/zh-TW/operations-guide.md](docs/zh-TW/operations-guide.md)、
[docs/zh-TW/qa-guide.html](docs/zh-TW/qa-guide.html)。
每一版新增的功能見 [CHANGELOG.zh-TW.md](CHANGELOG.zh-TW.md)（英文完整版 [CHANGELOG.md](CHANGELOG.md)）；
[升級方式](docs/usage.md#upgrading)（英文）每一版都一樣。

## 授權

[Apache-2.0](LICENSE)。第三方元件列在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
