# Hallpass — 操作手冊(維護者版)

2026-10-19 · 適用於 **Hallpass 0.13.0**(37 個 MCP 工具、side panel 三態、錄製 GIF 與對話框、
中斷、跳站確認、上傳資料夾詢問、0.7.0 的配對與提示修正、0.8.0 的「答案要誠實」、0.9.0 的「看得懂的面板」,
0.10.0 的「工作階段的網站計畫」、0.11.0 的「好幾個瀏覽器同時服務,由你決定 agent 用哪一個」,
0.11.1、0.11.2 的可靠性修正,0.12.0 的「按下與截圖前再確認一次網站」,0.12.1 把同樣的確認延伸到按鍵，0.12.2 讓截圖與座標使用同一套像素,0.12.3 的 JPEG 截圖與「頁面寬度變了就請 agent 重新截圖」,0.12.4 的「逾時後的頁面內動作不會事後生效」與縮放頁面上的座標修正，0.12.5 的「頁面忙到來不及回應時回答更準」,以及 0.13.0 的「側欄直接和你自己的 agent 對話」,見 §9.11)。

> 這份是中文的維護者手冊。英文的 README 是公開入口;開發從 <https://github.com/norton77930/hallpass> 繼續。
這份文件寫給**要開始用 AI(Claude Code)操作自己瀏覽器的人**。

## 0. 這是什麼(一分鐘版)

你在 **Claude Code** 終端機裡下指令,Claude Code 透過一個 MCP server 把「瀏覽器工具」的呼叫送進
Chrome 的擴充功能,由擴充功能在**你的 Chrome、你的登入狀態**下操作分頁。每一個會改變頁面的動作,
都受**你在側欄裡對每個網站做的決定**管:每次都問、照計畫、或不再詢問。

```
Claude Code ──stdio──▶ mcp-server.js ──loopback──▶ relay(native host)──▶ 擴充功能 service worker ──▶ 分頁
  (你打字的地方)        (每個 session 一個)        (Chrome 自己啟動)         (配對、同意、工具執行)
```

沒有任何遠端服務;三個程序都在你的電腦上。

## 1. 安裝(做一次)

> **不想碰 repo?用安裝包。**`npm run package` 會產出 `release/hallpass-<版本>.zip`(目前是 `hallpass-0.13.0.zip`,
> 發布後也可以從 release v0.13.0 下載;擴充功能資料夾 + 自足的
> host + `install.ps1` / `uninstall.ps1` + README)。解壓後跑 `install.ps1`,照它印出的路徑載入擴充功能、把 server
> 定義貼進你用的 MCP client(README 有 Claude Code / Claude Desktop / Codex CLI / Cursor 四種的位置)。只需要 Node 24,
> 不需要 npm、不需要 build。下面 1.2–1.4 是從 repo 安裝的方式。

### 1.1 前置
- Windows 11、**Node 24**(`node -v`)、npm。
- **Chrome**——你平常用的那個就可以(正式版 Chrome 152 驗收過)。安裝程式會在四個登錄位置註冊 native host:
  `Google\Chrome`、`Chromium`、`Microsoft\Edge`、`BraveSoftware\Brave-Browser`;其中 Chrome 跑過完整驗收,
  Edge 在 2026-10-03 實機驗證過(公開 repo issue #2 有紀錄),Brave 只註冊、未實機驗證。
  好幾個瀏覽器可以同時裝,見 §9.9。
  想把 agent 的登入狀態和日常瀏覽分開,才用專用 profile:`chrome.exe --user-data-dir=D:\chrome-agent-profile`。
  `--remote-debugging-port=9222` 只有跑自動測試才需要,日常使用**不要**加。
- **Claude Code** 已安裝且可登入(`claude --version`)。
- 下面的 `<repo>` 一律代表這個 repo 在你機器上的 checkout 路徑(自行代換,含空白的路徑記得加引號)。

### 1.2 建置
```powershell
cd "<repo>"
npm install
npx tsc -b
npm run build:extension:agent      # 產出 apps\extension\dist\agent(不是 dist\test)
npm run agent-host:install         # 寫入 %LOCALAPPDATA%\hallpass\ 與 HKCU 的 NativeMessagingHosts 登錄
```
`agent-host:install` 寫的 host manifest 直接指向這個 repo 的 `packages\agent-host\dist`,
所以**之後重新 build 不需要重新安裝**;搬移 repo 才需要。0.11.1 起,安裝時寫入的啟動器
(`%LOCALAPPDATA%\hallpass\native-host.cmd`)用**安裝當時那個 Node.js 的完整路徑**執行主機,那個檔案不見時
才改用 `PATH` 上的 `node`;所以換了 Node 版本或版本管理工具之後,也要重跑 `npm run agent-host:install`(見 §9.10)。

### 1.3 載入擴充功能
1. Chrome 開 `chrome://extensions`,右上角開啟「開發人員模式」。
2. 「載入未封裝項目」→ 選 `<repo>\apps\extension\dist\agent`。
3. 確認名稱是**「Hallpass」**(zh-TW 介面也顯示「Hallpass」),ID 是
   `adgpccmmbgnchnphfaoabfflfcepbopd`(manifest 內含固定 key,
   ID 不會變;native host 只允許這個 ID)。
4. 把它釘在工具列。點圖示或按 **Alt+A** 會開側欄;第一次看到的是「還沒有 agent 連上這個瀏覽器」,正常。
   輔助程式連上過之後,這一頁會有**複製 MCP 設定**(Claude Code 的指令)和**其他工具用的設定**(server 定義)
   兩個按鈕,下一節就用得到;從沒連上過時,它會請你到下載的 Hallpass 資料夾執行安裝程式。

### 1.4 把 MCP server 加進你的 AI 工具
**最省事的做法**:在側欄「還沒有 agent 連上這個瀏覽器」那一頁按**複製 MCP 設定**,貼到終端機執行(內容和安裝程式印出的
Claude Code 指令一樣);別的工具按**其他工具用的設定**,把 server 定義貼進它的設定檔。設定頁的**連線與診斷**分頁
(「MCP 設定」)和**外部代理程式**分頁沒有 agent 時的畫面也有同樣兩個按鈕。下面是手動的做法。

server 是標準的 stdio MCP,任何支援 MCP 的工具都能接。**CodeBuddy**:側欄對話面板右上角 CodeBuddy Settings → MCP 頁籤 → 添加 MCP,貼
`{ "mcpServers": { "hallpass": { "type": "stdio", "command": "node", "args": ["<repo>\packages\agent-host\dist\mcp-server.js"] } } }`。
**Cursor**:Settings → MCP → Add new global MCP server(`~\.cursor\mcp.json`),同樣的 `mcpServers` 區塊(不需要 `type`)。
**Claude Code** 二選一。指令版(在任何目錄執行,`--scope user` 讓每個專案都能用):
```powershell
claude mcp add hallpass --scope user -- node "<repo>\packages\agent-host\dist\mcp-server.js"
claude mcp list        # 應看到 hallpass
```
或在 `~/.claude.json`(或專案的 `.mcp.json`)加:
```json
{ "mcpServers": { "hallpass": { "command": "node",
  "args": ["<repo>\\packages\\agent-host\\dist\\mcp-server.js"] } } }
```
工具在 Claude Code 裡的名字是 `mcp__hallpass__<工具名>`,例如 `mcp__hallpass__read_page`。

## 2. 第一次使用

1. Chrome 開著(你平常用的或專用 profile 都可以),擴充功能已載入。
2. 開 Claude Code,例如:「用 hallpass 打開 https://en.wikipedia.org,告訴我首頁的標題」。
3. 第一通工具呼叫會讓側欄跳出**配對卡**:「Claude Code 想連上這個瀏覽器」→ 按**允許配對**。
   你正在用的那個視窗開著側欄時,有 **45 秒**;沒開(或側欄在別的視窗)時,工具列圖示會出現紅色 **!**、
   agent 會轉告你去哪裡按,卡片最多等 **2 分鐘**。逾時那一通會失敗,再叫一次就會再問。
   配對只做一次,之後 Chrome 重開也記得。
4. 第一個會**改變頁面**的動作(點擊、輸入、導航…)會跳出**同意卡**:
   「Claude Code 想在 wikipedia.org 上點擊頁面元素」→ 三個選項:
   - **只允許這一次** — 這個動作過,下一個再問(預設模式 `ask`)。
   - **這個網站以後都允許** — 這個站切到 `skip-checks`,之後不再問。
   - **拒絕** — 這個動作回「拒絕」給 agent。
5. agent 在動的分頁會被圈成一個分頁群組(標題 Hallpass,每個工作階段一種顏色);側欄會出現那個 session 的卡片。
6. 占著的分頁右上角有一張小卡(045),見 §3.1。

## 3. 側欄怎麼看

| 畫面 | 你會看到 | 你能做 |
|---|---|---|
| **未連線** | 置中的一頁:發生什麼(未配對 / 連線中斷)、下一步怎麼做、「重新檢查連線」、「技術資訊」(relay pid、`bridge.json` 路徑、最後斷線原因)。「未配對」那一頁還有**複製 MCP 設定**(主要按鈕)與**其他工具用的設定**;輔助程式連不上或連線中斷時,「重新檢查連線」仍是主要按鈕,兩個複製按鈕較低調;輔助程式從沒回報過位置時,改請你到下載的資料夾執行安裝程式 | 複製設定貼進你的 AI 工具;重試;看技術資訊回報問題 |
| **已連線** | 狀態列「● 已連線 · 2 個工作階段」（一個是「1 個工作階段」，沒有是「沒有工作階段」）、「更多選項」、每個工作階段一張卡、**允許 agent 操作的網站**清單 | 看有幾個工作階段；在「更多選項」解除某個 agent 的配對；操作卡片與網站列 |
| **提示卡**（疊在最上面） | 配對卡／同意卡／計畫卡／問題卡，一次一張，依到達順序 | 回答 |

![0.9.0 的側欄（淺色）：同意卡、狀態列、兩張工作階段卡片](../media/016-panel-zh-TW-light.png)

**這個瀏覽器**（0.11.0）：狀態列下面一行「這個瀏覽器：{名稱}」，旁邊「重新命名」（1–40 字）；還有其他瀏覽器
在執行 Hallpass 時再一行「另有 N 個瀏覽器已連線」，只寫數量、不寫是哪些（見 §9.9）。

**狀態列**只寫連線狀態和工作階段數，不寫任何 agent 的名字；產品名稱只在瀏覽器的側欄標題出現一次。
**更多選項**裡列出每一個配對過的 agent（用它的顯示名稱），各自有一個「解除配對」，只解除那一個。

**工作階段卡片**，一個工作階段一張：

- **標題**：「agent 名稱 · 專案資料夾」，例如「Claude Code · shop-frontend」。資料夾名稱太長時，
  約 24 個字之後以「…」截斷（滑鼠停在上面看得到全名）。本機主機沒有送專案名稱時（0.8.0 的主機，
  或工作目錄是磁碟機根目錄、使用者家目錄），標題改寫開始時間，例如「Claude Code · 14:02 開始」。
  同一個資料夾開了兩個工作階段，就靠開始時間分辨。升級主機之前就開著的 Claude Code 工作階段，
  跑的還是舊的主機程式，要關掉重開，標題才會出現資料夾名稱。
  側欄對話（Usher）的卡片不是這樣：標題是那段對話的標題，還沒有標題時寫「Usher」，對話改標題時
  側欄開著就跟著變，不會出現資料夾名稱或內部 ID（045 FR-662）。外部 agent 的卡片標題不變。
- **第二行**：「14:02 開始 · 持有 2 個分頁：{網站}」，沒有分頁時寫「沒有持有分頁」。標題已經寫了
  開始時間（沒有資料夾名稱）時，第二行不再重複，只寫分頁。
- **狀態**，三種之一：
  - 「正在操作」：它有呼叫正在進行。
  - 「等你回答」：側欄最上面正在問你的那張提示卡是它的；卡片外框會變成警示色。
    這個狀態優先於「正在操作」。
  - 「待命中 · 上次動作：{時間}」：時間是「剛剛」、「12 分鐘前」或「1 小時 5 分鐘前」，側欄開著時每分鐘更新。
- **左側顏色條**：這個工作階段的顏色，和它在分頁列上的 `Hallpass` 群組同一色（見 §9.6）。
- **網站計畫**（0.10.0）：你核准過這個工作階段的網站計畫時，卡片多一行「網站計畫：{n} 個網站」，可以展開看清單，
  旁邊有「撤回網站計畫」（見 §9.7）。
- **技術資訊**（收合）：「工作階段 ID：…」，回報問題時用；卡片其他地方不會出現這個 ID。
- **按鈕**只出現做得到的，「結束工作階段」永遠在最左邊、位置不會跳：
  - **結束工作階段**：一直都在。那個工作階段結束，agent 那端的呼叫會收到 `owner-stopped`；它的分頁留著、
    變回你的。agent 下一次呼叫會自動開新的工作階段，不用重啟 Claude Code。
  - **中斷這一步**：只在「正在操作」時出現。只結束正在跑的那一步（詳見 §9.3），工作階段、分頁、授權、
    錄影全部留著；剛好在那一步結束的瞬間按下，會顯示「沒有進行中的動作」。
    「等你回答」時不會出現這個按鈕：直接回答那張問題卡（例如按「拒絕」）就好。
  - **收回分頁（N）**：只在它持有分頁時出現，N 是分頁數。它佔的分頁全部還你（群組、頁面小卡解除），
    工作階段還在；它之後要動這些分頁會被拒，可以自己再開新分頁。

**網站列**，一個網站一列：網站名稱、模式下拉選單（選「不問就直接做」時，選單有警示色邊框，
沒有另外的標籤）、「允許讀取 console 與網路紀錄」勾選框、「撤銷」按鈕（螢幕閱讀器唸的是「撤銷 {網站}」）。

**允許上傳的資料夾**：agent 只能從這些資料夾把你電腦上的檔案放進網頁（`file_upload`）。清單是空的時候寫
「目前沒有」；agent 要上傳其他地方的檔案時會先跳卡片問你，你回答「這些資料夾以後都可以」的資料夾就會列在
這裡，旁邊有「忘記」可以移除。最後一行小字是清單檔案的位置（`%LOCALAPPDATA%\hallpass\config.json`，
`uploadRoots`），也可以手動編輯。

頁面小卡選單裡的「回到代理程式的分頁」可以跳回它的主分頁(§3.1)。

### 3.1 頁面右上角的小卡（045）

agent 占著的每一個分頁，右上角（你選了「移到下方」就在右下角）都有一張小卡，取代以前頁面頂端的橫幅。
小卡跟著瀏覽器的淺色／深色，有自己的底色、邊框和陰影，在任何網頁上都分得出來。它只有兩種樣子
（外加停止後的「已停止」）：

| 狀態 | 小卡寫什麼 | 有什麼 |
|---|---|---|
| **正在操作** | 「正在操作這個分頁」 | 「停止」、「⋯」選單，頁面邊緣發光 |
| **閒置**（只是占著分頁） | 「Hallpass · 閒置」，比較小 | 沒有「停止」、沒有發光；按小卡本身會打開選單 |
| **已停止**（只有外部 agent，034） | 「已停止」 | 「繼續」取代「停止」，其餘照舊 |

- **什麼時候算「正在操作」**：外部 agent 有呼叫在跑，以及最後一個呼叫結束後約 5 秒；之後轉成閒置。
  側欄對話的工作階段在一輪對話進行中、且用過或正等著這個分頁的瀏覽器工具時是正在操作，這一輪結束就轉閒置。
  閒置的小卡會一直留著，直到工作階段放掉分頁或結束。工作階段狀態一變，它占著的每個分頁約 1 秒內都會更新。
- **選單**（按「⋯」，閒置時按小卡）：「回到代理程式的分頁」、「打開側邊欄」、「移到上方」或「移到下方」
  （寫的是另一邊）。外部 agent 的選單還有「停止這個代理」：和 034 的「停止」一樣把工作階段停住，
  它的下一個呼叫會被拒絕；側欄對話閒置時沒有東西可停，所以選單沒有這一項。選單按 Escape、按選單外面、
  或選了一項之後關閉，往頁面中間展開。
- **閒置時按到停止**：剛好在轉閒置的瞬間按下「停止」，小卡會寫「目前沒有要停止的動作」，不會沒反應。
- **只認你自己的按**：「停止」、「繼續」、「⋯」、閒置的小卡和每個選單項目，只有瀏覽器標成使用者本人的按下才算；
  agent 或網頁按都沒用，也不會打開選單。
- **位置**：移動與讓開行為照 035：agent 的游標、點擊位置或瞄準的元素在小卡底下時，小卡暫時移到另一邊。
- 每個字在 360 px 寬的視窗以上都放得進一行。「停止沒有送達」等提示照 034 顯示，樣子換成小卡。

### 3.2 設定頁(047:一致的外觀與「總覽」)

側欄、設定頁和頁面上的小卡現在共用同一組顏色,和 agent 操作網頁時頁面邊緣那圈藍色光暈同一個色系;
所有「需要你處理」的項目(側欄和設定頁都一樣)都用圓形的 **!** 徽章,旁邊的文字說明是什麼問題。

設定頁在側欄選單、第一次開啟的卡片,或 `chrome://extensions` 的「擴充功能選項」打開。它一打開是**總覽**:
最上面說「一切正常」,或「有 N 件事需要處理」;下面每一件事一列,附一個按鈕直接開到能處理的分頁;再下面是六張
狀態卡(連線、Usher、外部代理程式、網站、上傳資料夾、agent 技能),按一張就開對應的分頁。總覽之後是四個分頁:

| 分頁 | 在這裡做什麼 |
|---|---|
| **側欄 Usher** | Usher 的狀態、下載、登入與測試;「讓側欄的代理程式使用瀏覽器工具」的開關與它的狀態表 |
| **外部代理程式** | 配對過的 agent 與「解除配對」;「給程式代理的技能(skill)」的安裝與更新。還沒有 agent 配對時,這裡會說下一步,並有**複製 MCP 設定**與**其他工具用的設定** |
| **網站與權限** | 每個網站的模式與診斷授權(可撤銷、可還原),以及上傳資料夾 |
| **連線與診斷** | 輔助程式是否連上、版本、這個瀏覽器的名稱(可重新命名)、「MCP 設定」(同樣兩個複製按鈕,內容和安裝程式印的一樣)、代理程式最後輸出的複製,以及**外觀**(主題與語言) |

- 舊的連結照舊可用:`#agents`、`#tools` 開到「側欄 Usher」,`#sites` 開到「網站與權限」,`#connection` 開到
  「連線與診斷」;別的位址開到總覽。側欄傳過來的連結不用改。
- 沒有任何設定被拿掉,只是換了位置。每個空白的清單都會寫下一步該做什麼。
- 複製的 MCP 設定要用到「MCP server 的位置」,這是輔助程式每次連上擴充功能時回報、擴充功能記下來的;
  所以升級主機後要重新安裝,位置才會出現。位置只用在這兩個複製按鈕和側欄的「技術資訊」,
  設定頁的「複製連線資訊」(診斷)仍然不含任何路徑。

## 4. 三種網站模式與其他授權

| 模式 | 意思 | 適合 |
|---|---|---|
| `ask`(每次都先問我) | 每一個改變頁面的動作都跳同意卡 | 預設;不熟的網站、有帳號的網站 |
| `follow-a-plan`(照計畫) | `browser_batch` 多步呼叫整批核准一次(計畫卡),單步動作照樣問 | 表單填寫這類固定流程 |
| `skip-checks`(不問就直接做) | 這個站完全不問。清單上這個站的下拉選單有警示色邊框 | 你信任、沒有敏感資料的站 |

- **工作階段的網站計畫**(0.10.0):agent 用 `propose_sites` 先列出這個任務要用的網站,你在側欄一次核准;
  只限那個工作階段、那些網站的頁面動作不再每次問。詳見 §9.7。
- **診斷授權**(每站一個勾選):開了才允許 `read_console` / `read_network` / `evaluate`。
  `evaluate` 會在頁面裡執行程式,視為效果、也受站點模式管。
- **上傳**:agent 只能上傳 `%LOCALAPPDATA%\hallpass\config.json` 裡 `uploadRoots` 列出的目錄
  下的檔案。安裝時是空陣列 = 不能上傳。例如:
  ```json
  { "uploadRoots": ["D:\\agent-uploads"] }
  ```
  (0.6.0 起清單以外的檔案會當下詢問你,見 §9.3;0.8.0 起 `browser_batch` 裡也能上傳,見 §9.5。)
- **下載**:頁面觸發的下載照常落在 Chrome 的下載資料夾;agent 用 `downloads_context` /
  `wait download-complete` 得知檔名與狀態,然後用自己的檔案工具讀。擴充功能不會啟動、開啟、移動或刪除任何下載。
- **表單值**:agent 讀得到欄位目前的值;密碼、hidden、以及 autocomplete 標為密碼 / 一次性驗證碼 /
  信用卡的欄位一律遮罩(`redacted`),值不會離開頁面。
- **錄製**(`gif_recorder`,008):一個 session 一份錄製,每個會改變頁面的動作(含 `browser_batch`
  的每一步)拍一張,上限 200 張;匯出寫進 Chrome 的下載資料夾,和其他下載一樣受 `downloads_context`
  / `wait download-complete` 管理。錄製不需要額外授權——它拍的就是 agent 自己動過的分頁。
- **對話框**(`dialog`,008):頁面的 alert / confirm / prompt 由 agent 回答,但按「確定」和點擊一樣
  受站點模式管;按「取消」與 alert 不問。詳見 §9。

## 5. 注意事項(踩過的坑)

1. **Chrome 頂端的「Hallpass 已開始對此瀏覽器進行偵錯」橫幅**:這是輸入走瀏覽器層級(CDP)
   的正常現象,參考套件也一樣。**不要按「取消」**——按了之後所有點擊/輸入會回 `input-unavailable`,
   要等 agent 下次重新附著(或停止 session 再來)。
2. **受限頁面**:`chrome://`、Chrome 線上應用程式商店、`file://` 等,agent 拿不到、也不能導航過去。
3. **要登入的網站先自己登入**。agent 用的是你的 profile,cookie 共用;它看得到你登入後的畫面,所以
   對敏感網站(銀行、健康、約會)不要開 `skip-checks`,最好連 `ask` 都別給。
4. **截圖會閃一下**:`screenshot` 要切到那個分頁擷取再切回來,屬正常。
5. **多個 Claude Code 同時用同一個 Chrome 可以**:每個 session 各自一個分頁群組,互不搶分頁;
   別人持有的分頁對它是「not-yours」。
6. **好幾個瀏覽器同時裝也可以**(0.11.0):每一個都在服務;agent 第一次會先被要求問你用哪一個,選了就記住。
   配對與網站授權各瀏覽器分開,在一個瀏覽器允許的不會讓它在另一個做任何事(見 §9.9)。
7. **Chrome 關掉 = 橋接結束**:relay 是 Chrome 啟動的,Chrome 退出它就結束;agent 下一通呼叫會回
   `bridge-lost`,重開 Chrome 後自動恢復(10 秒內),不用重啟 Claude Code。
8. **重新 build 之後要重載擴充功能**(`chrome://extensions` → 重新載入);host 端不用重裝。
9. **側欄語言**跟 Chrome 介面語言:`zh-TW` 顯示中文,其他一律英文。
10. **一次只回答一張提示卡**;卡片上有 agent 名稱與網站,確認是你預期的那一個再按。
11. **不要在敏感頁面按「這個網站以後都允許」**——那是持久設定(存在 `storage.local`),
    要收回去側欄清單按「撤銷」。

## 6. 給 AI 的指令範例

- 讀:「用 hallpass 打開 https://github.com/octocat/Hello-World,把 README 的前三段讀給我。」
- 找 + 點:「在這個分頁找『Sign in』連結並點下去,然後告訴我現在的網址。」
- 表單:「打開 https://httpbin.org/forms/post,customer name 填 Ada,size 選 Large,不要送出;
  用 read_page 確認欄位值後回報。」
- 多步一次核准:「用 browser_batch 一次做:點搜尋框 → 輸入 chrome extension → 按 Enter → 等 1 秒。」
- 下載:「導航到 https://github.com/octocat/Hello-World/archive/refs/heads/master.zip,
  用 wait download-complete 等它下完,告訴我檔案路徑。」
- 多分頁:「開兩個分頁分別打開 A 站和 B 站,比較兩邊的標題。」

agent 回報 `not-yours` / `held-by-session` 表示那個分頁不是它的(你的或別的 session 的);要它用
`tabs_claim` 拿走沒人持有的分頁,或自己 `tabs_create`。點擊後開出來的新分頁也一樣不屬於它
(0.8.0 起答案會寫 `held: false`),要先 `tabs_claim`。

## 7. 疑難排解

| 現象 | 先看 | 處理 |
|---|---|---|
| 側欄「還沒有 agent 連上」,但 Claude Code 已呼叫 | `claude mcp list` 有沒有 `hallpass`;擴充功能 ID 是否正確;`%LOCALAPPDATA%\hallpass\bridge.json` 是否存在 | 沒安裝就 `npm run agent-host:install`;ID 不對就重新載入 `dist\agent` |
| 側欄一直「還沒有 agent 連上」,`relay.log` 沒有新紀錄 | 主機一啟動就結束(多半是瀏覽器的環境找不到 `node`) | 0.11.1 起重新安裝主機即可(見 §9.10);舊版可從有正常 `PATH` 的地方重開瀏覽器 |
| 側欄「和本機 agent 的連線中斷了」 | 展開「技術資訊」看最後斷線原因;`%LOCALAPPDATA%\hallpass\relay.log` | 通常自己恢復;沒有就按「重新檢查連線」,再不行重啟 Claude Code |
| 呼叫回 `not-paired` | 配對卡有沒有在時限內按(所在視窗開著側欄 45 秒;沒開時 2 分鐘,圖示有紅色「!」) | 再叫一次,按「允許配對」 |
| 呼叫回 `bridge-lost` | Chrome 是否關了 | 開 Chrome,10 秒內自動恢復 |
| 點擊/輸入回 `input-unavailable` | 是否按了偵錯橫幅的「取消」 | 停止 session 後重來,別按取消 |
| 呼叫回 `denied` + `restricted-page` | 目標是 `chrome://` 之類 | 換一般網頁 |
| 呼叫回 `stale` | 頁面已經被換掉(`stale-reference`)或分頁已經不在(`tab-gone`) | 讓 agent 先 `wait` 或重新 `read_page` |
| 呼叫回 `failed` + `page-not-responding`(0.8.0) | 頁面 10 秒沒回應;輸入可能已經生效 | 先截圖或讀頁面看狀態,再決定要不要重送;卡住的分頁可以關掉重開(見 §9.5) |
| 上傳回 `upload-not-allowed` | `config.json` 的 `uploadRoots` | 把目錄加進去 |
| 診斷工具回 `denied` | 設定頁「網站與權限」分頁裡該站的診斷授權 | 勾起來 |
| `propose_sites` 回 `unavailable`(0.10.0) | 擴充功能是不是還是舊版 | `chrome://extensions` 重新載入擴充功能(見 §9.7) |
| 呼叫回 `browser-not-chosen`(0.11.0) | 是不是有兩個以上的瀏覽器在執行 Hallpass,而這個 agent 還沒選過(或記住的那個沒開);答案裡列著每個瀏覽器的名稱與 id | 告訴 agent 用哪一個(它會 `select_browser`),或叫它 `request_browser_choice` 讓你在瀏覽器裡按(見 §9.9) |
| 呼叫回 `browser-disconnected`(0.11.0) | 這個 session 正在用的瀏覽器是不是關了 | 重開那個瀏覽器,或告訴 agent 改用另一個 |
| 清單上有「Browser」或「Browser (older Hallpass)」(0.11.0) | 那個瀏覽器的擴充功能還沒重新載入,或還在用升級前啟動的主機 | 到那個瀏覽器的 `chrome://extensions` 重新載入;後者重開瀏覽器 |

日誌:relay 與 host 只記穩定代碼(`relay.started / superseded / unowned / chrome.closed`,0.10.0 的
`relay.standby / relay.owned` 在 0.11.0 已隨待命機制拿掉;還有 `agent.call.completed …`),不記頁面內容;放心附在回報裡。

## 8. 更新與移除

- **升級到 0.13.0(從 0.3.0 之後的任何版本)**:名稱、路徑、MCP server 名稱(`hallpass`)都沒變,只有兩步,
  先後順序都可以:
  1. **重新安裝主機**(這一版主機有改,主機與擴充功能的版本要一致)。安裝包使用者從 release v0.13.0
     (<https://github.com/norton77930/hallpass/releases/tag/v0.13.0>)下載 `hallpass-0.13.0.zip`,解壓縮到原本的
     資料夾(蓋掉 `extension\`、`host\`、兩個 `.ps1` 和 README),重新執行 `install.ps1`;從 repo 安裝的人先
     `npm run build`,再跑 `npm run agent-host:install`。`tabs_context` 的提示文字(0.12.0)、選瀏覽器時的側欄提醒句(0.11.2)、主機啟動器用完整路徑找 Node.js(0.11.1)、多瀏覽器選擇(0.11.0)、
     網站計畫(0.10.0)、工作階段卡片上的專案名稱(0.9.0)、batch 裡上傳檔案與配對卡片自動收回(0.8.0),
     都需要新版的主機。已經開著的 MCP client(例如升級前就開著的 Claude Code 工作階段)要關掉重開一次,
     才會用到新的主機;沒重開的,卡片標題會一直是開始時間。
  2. `chrome://extensions` → 對這個擴充功能按**重新載入**;裝了 Hallpass 的瀏覽器有好幾個時,每一個都要重新載入
     (沒重新載入的會以「Browser」列出,也跳不出選擇卡)。

  升級途中主機和擴充功能的版本可以不同:只做了其中一步時,就照前一版的方式運作,不會出錯(見 §9.10、§9.9、
  §9.7、§9.6 與 §9.5 的升級提醒)。從 0.10.x 或更早升上來的話,0.11.0 的多瀏覽器選擇也一起生效;從 0.8.0 或更早
  升上來的話,0.9.0 的「看得懂的面板」也一起生效;從 0.7.0 或更早升上來的話,0.8.0 的「答案要誠實」也一起生效;
  從 0.6.0 或更早升上來的話,0.7.0 的「連線時不跳卡片、『忽略』只拒絕一次」也一起生效。配對、網站模式和
  `config.json` 都留著。還在 0.2.0 或更早的話,先照下一條做。
- **從 0.2.0 升級到 0.3.0(改名)**:MCP server 改叫 `hallpass`、host 改叫 `com.hallpass.host`、資料夾改為
  `%LOCALAPPDATA%\hallpass\`。安裝包使用者照 `scripts/package/README.md` §2.1 的四步;從 repo 安裝的人重跑
  `npm run agent-host:install`(它會移除舊註冊並印出來)、`claude mcp remove poc-browser`、再 `claude mcp add hallpass …`、
  重新載入擴充功能。配對與站點模式都留著(擴充功能 ID 不變);上傳白名單要在新的 `config.json` 重填。

- **更新程式碼**:`git pull`(或取得新檔)→ `npm run build`(= `npx tsc -b` + 擴充功能)→
  `chrome://extensions` 重新載入。host 指向 repo 的 dist,自動生效(註冊本身不用重做;版本說明要求重裝主機時,
  例如 0.11.0、0.11.1,照上面跑 `npm run agent-host:install`);Claude Code 下一次啟動 server 用新的。
- **移除**:`npm run agent-host:uninstall`(刪 `%LOCALAPPDATA%\hallpass` 與登錄鍵)、
  `claude mcp remove hallpass`、在 `chrome://extensions` 移除擴充功能。安裝包的 `uninstall.ps1` 遇到安裝前留下的
  備份(`.bak`)時會把它放回去並重新註冊,Chrome、Chromium、Edge 與 Brave 四個登錄位置都會重新指回。
  從 0.13.0 起它也會刪掉側欄對話留下的檔案,但**保留 `scratch\`** 並告訴你位置(見 §9.11)。
- **從 0.1.x 升級**:安裝包使用者把新 zip 蓋進同一個資料夾 → 重跑 `install.ps1` → 重新載入擴充功能;
  Chrome 會問一次 `offscreen` 權限,配對、站點模式、`config.json` 都留著(`scripts/package/README.md`
  §2.1 與 QA 指南是同一份說明,已用 `tests/acceptance/upgrade-proof.mjs` + `upgrade-host-proof.ps1` 驗過)。

## 9. 008 新增的兩個工具與 `offscreen` 權限

工具數量 **29 → 31**:

| 工具 | 做什麼 | 受什麼管 |
|---|---|---|
| `gif_recorder {action, filename?}` | `start` / `stop` / `export` / `clear`。一個 session 一份錄製;`start` 先拍一張現況,之後每個會改變頁面的動作(`browser_batch` 的每一步各算一張)拍一張,讀取類不拍;上限 **200 張**,滿了之後每個回覆都帶 `recording.full`。`export` 可給檔名(英數字、空白、`-`、`_`、`.`,不可 `.` 開頭,≤ 80 字),不給就是 `agent-recording-<時間>.gif` | 不另外徵詢——它拍的是 agent 自己操作的分頁;檔名不合文法直接回 `invalid-filename`,沒有畫面回 `empty-recording` |
| `dialog {tabId, action, promptText?}` | 回答頁面的 alert / confirm / prompt。對話框開著時,對那個分頁的其他工具一律立刻回 `blocked-by-dialog`(實測 6–7 ms) | `dismiss` 與 alert 不問;`confirm` / `prompt` 的 `accept` 視同一次點擊,受站點模式管;例外是「承接」:同一分頁上剛核准的動作在 1000 ms 內引出的對話框不再問,側欄出通知卡 |

**`offscreen` 權限(0.2.0 加入,0.3.0 唯一超出 005 的權限)**

- 用途只有一個:把錄到的畫面在一個背景文件裡編成 GIF(`reasons: ["BLOBS"]`)。
- 這個文件**只**載入擴充功能自己的兩個模組與 GIF 編碼器,**不發任何網路請求**,`chrome.*` 只用到
  `chrome.runtime.onMessage`;它只收得到本擴充功能寄出、且訊息型別以 `recording/` 開頭的訊息,
  帶 `tab` 的寄件者一律拒絕(網頁拿不到任何一張畫面)。
- 生命週期:第一次 `start` 時開,錄製全部清空且沒有待撤銷的 blob URL 時關(**閒置就關**)。
  它是獨立的 target:**service worker 被回收或被殺掉,畫面不會不見**(2026-09-19 的實測)。
- 匯出流程:編碼 → `chrome.downloads.download` → **等瀏覽器說完成** → 撤銷 blob URL → 清掉畫面 →
  文件閒置就關。下載失敗(`download-failed`)時**畫面原封不動留著**,agent 可以再匯出一次;
  回報的檔名是**瀏覽器實際存下來的那個**(同名會變 `TC-1234 (1).gif`)。
- `narrow` build 的 manifest 完全沒動;兩份 manifest 都有 contract test 釘住。

## 9.1 012 新增的兩件事(0.4.0,工具數 31 → 32)

**`viewport {tabId, action, width?, height?}`**:給某一個分頁一個**模擬的視窗大小**(320–4096 px),
頁面就照那個寬高重新排版——手機寬、平板寬、寬螢幕都可以,**你自己的瀏覽器視窗完全不動**。它用的是
Chrome DevTools 協定的畫面模擬,不是把視窗拉大拉小,因為視窗是你的;`resize_window` 留給「真的必須
改視窗」的少數情況,兩個工具互不影響。**截圖**跟著改:分頁被模擬時拍的就是那個模擬視窗的整張畫面,
`region` 以 CSS 像素裁切但**按畫面自己的密度**取像(在 DPR 1.25 或 2 的螢幕上不會再少裁 25 %),
另外新增 `scale`(0.1–1)可以要一張比較小的圖;圖太大時會直接回「請用 scale ≤ 多少重試」。

**放開分頁時一定會清掉**:模擬在 Chrome 裡**不會因為 debugger 斷線就消失**(2026-09-21 實測),
所以擴充功能在每一條「放開」路徑上都會先主動清除——`reset`、`tabs_release`、你在側欄按「還我分頁」、
解除配對、撤銷授權、session 結束都算。也就是說,**agent 不可能把你的分頁留在手機寬**;側欄的活動
紀錄會寫「視窗模擬為 375x812」與清除的那一行。

## 9.2 013 新增:把 agent 剛拍的截圖放進頁面(0.5.0,工具數 32 → 33)

**`upload_image {tabId, imageId, ref | coordinate, filename?}`**:把**這個 session 自己拍的截圖**
放進它正在操作的頁面——不需要先存成檔案,也不會存成檔案。每一張截圖的回覆(`screenshot` 與
`computer` 的 screenshot 動作)現在都會帶一個 `imageId`,agent 直接引用它:給 `ref` 就放進
`<input type="file">`(頁面自己用按鈕藏起來的那種也放得進去),給 `coordinate` 就在那個點上做一次
拖放(dragenter → dragover → drop),同源子框架往下**一層**也找得到;檔名預設跟著圖的格式：整頁截圖 `screenshot.jpg`、局部截圖 `screenshot.png`。

- **留什麼**:只有那張截圖的位元組、它的型別與拍攝時間,**只在本機 MCP server(host)的程序記憶體裡**,
  不寫磁碟、不進瀏覽器儲存、側欄也讀不到;另一個 agent 的 session 是另一個程序,拿不到你這個的 id。
- **留多久**:**5 分鐘**,而且一個 session 總共最多留 **8 MiB**;超過就先丟最舊的,單張太大的直接不留
  並在回覆裡說「不能之後上傳」。過期或被丟掉的 id 會被明確拒絕(`expired` / `evicted`),agent 應該
  重新拍一張——這些拒絕發生在 host 端,**頁面完全不會被碰到**。
- **經過站點同意**:放檔案進頁面就是改頁面,所以跟點擊一樣受站點模式管——`ask` 會出同意卡(0.6.0 起
  卡上直接寫是哪一種放法:「把代理拍的截圖放進頁面的檔案欄位」或「把代理拍的截圖拖放到頁面上的位置」,
  一樣不會出現 id 或檔名)、`skip-checks` 直接做、撤銷授權就拒絕;錄製中也會拍一張。做成之後側欄的
  活動紀錄會寫「檔案已放進 {站點} 的表單」或「截圖已拖放到 {站點}」。
- **兩種投遞**:檔案輸入框(頁面的 `input`/`change` 會跑,回覆帶頁面自己讀回來的檔名與大小)與
  拖放(回覆帶投遞的座標)。你自己磁碟上的檔案仍然走 `file_upload` 與它的 upload roots。

## 9.3 014 新增:中斷、跳站確認、上傳資料夾詢問(0.6.0,工具數不變仍是 33)

**中斷(側欄按鈕,不是工具)**:session 卡片上「停止」旁邊多一個**中斷**。按下去只結束**正在跑的那一步**,
一秒內一定有答案,不管那一步在等什麼(`wait`、還沒有人回答的同意卡、跑很久的批次步驟都算)。其他東西全部
留著:配對、分頁與分頁群組、網站模式與診斷授權、正在錄的 GIF、已套用的模擬視窗大小。agent 收到的答案是
`stopped / owner-interrupted`,而且會告訴它**剛才有沒有東西已經送進頁面**(鍵盤、點擊這類已經送出去的動作
會說「可能已經生效」,還沒送出去的會說「沒有任何東西被送出」),它自己決定要不要重試。批次會照原本的慣例
回報:跑完的、被中斷在第幾步、沒跑到的。沒有任何東西在跑時按下去,只會出現一行提示,不會有任何副作用。
「停止」的行為完全沒變——那是結束整個 session。

**跳站確認**:agent 操作中的分頁,從原本的網站跳到**你從來沒決定過的網站**時(點擊後被轉址、登入服務、
短網址),造成這件事的那一次呼叫會在回覆裡說明「這個分頁從 A 到了 B,下一次呼叫會問擁有者」,而**下一次**
對那個分頁的呼叫(連讀取都算)會跳出卡片,卡上同時寫出兩個網站,三個答案:**繼續**(這次 session 有效)、
**一律允許**(記住 A→B 這一組,以後不再問)、**拒絕**(只拒絕這一次,回 `denied / site-transition-declined`;
session 繼續,問題留著等下一次呼叫)。要**離開**的呼叫不會被擋:換去別的網址、關掉分頁、把分頁還你,
都直接放行——不然 agent 發現自己不該在那裡也走不掉。本機位址(127.0.0.1/localhost)之間的跳轉不會問。
記住的組合列在側欄「允許 agent 操作的網站」下面,寫著上次使用時間,旁邊有**撤銷**。

**上傳資料夾詢問**:`file_upload` 遇到 `uploadRoots` 以外的檔案,以前直接拒絕(要先手動改 `config.json`);
0.6.0 改成**當下問你**。本機主機會把這次呼叫停住(最多等 125 秒),側欄完整列出每個檔案的路徑與它所在的
資料夾,三個答案:**這些檔案這次就好**、**這些資料夾以後都可以**(寫進 `config.json` 的 `uploadRoots`)、
**拒絕**。磁碟機或網路分享的根目錄(`C:\`、`\\server\share`)**永遠不會**被加進清單,那些檔案只會以
「這次就好」放行,回覆裡會說原因。檔案太多、總量太大會照舊直接拒絕,而且是在問你**之前**就判斷完——
不會讓你為了一個怎樣都會失敗的呼叫去放寬清單。允許的資料夾也列在側欄,各自有**撤銷**;這份清單只有你
(和這個檔案本身)能改,agent 呼叫得到的任何工具都讀不到、也加不了。

> **升級提醒**:0.6.0 的擴充功能要配 0.6.0 的本機主機,請**重新安裝主機**(`npm run agent-host:install`,
> 安裝包使用者是 `install.ps1`)。舊主機(0.5.0)遇到允許資料夾以外的檔案只會回 `upload-not-allowed`
> 直接拒絕,不會問你;擴充功能會先問主機做得到什麼,所以新擴充功能配舊主機就跟 0.5.0 一樣,不會出錯,
> 只是沒有這個問題卡片。

## 9.4 0.7.0:配對與提示修正(工具數不變仍是 33)

- **配對只在第一次呼叫工具時才問**(004 FR-059a):agent 連上來(MCP initialize、relay 重新連上)不再跳配對卡片,
  要等它第一次呼叫工具。同一個 agent 有好幾條連線在等時,卡片寫出有幾條,新加入的那條會標出來。
- **「忽略」馬上回覆 agent**(003 FR-032a、006 FR-084):忽略配對卡片,等著的呼叫立刻以 `denied / not-paired`
  結束並附「不要重試」的提示,下一次呼叫會重新跳卡片。**解除配對**仍然拒絕這個 session 之後的每一次呼叫,
  提示裡會叫 agent 用 `/mcp` 重新連線。
- **以你眼前的視窗為準**(011 D-011-6):「!」徽章、配對與同意卡的 2 分鐘等待,看的是你目前所在視窗有沒有
  Hallpass 側欄;別的視窗開著側欄,不會再把卡片藏起來或把等待縮成 45 秒。卡片仍會送到每一個開著的側欄。
- **紅色邊框**:agent 操作中的分頁重新載入或換頁(包括 F5)後紅框還在;擴充功能重新載入之前就開著的分頁也會畫出來。

> **升級提醒**:請**重新安裝主機**(`npm run agent-host:install`,安裝包使用者是 `install.ps1`)。
> 連線時不跳卡片、「忽略」只拒絕一次,都在主機裡;已安裝的 0.6.0 主機在你按「忽略」之後,
> 仍會拒絕這個 session 之後的每一次呼叫。

## 9.5 0.8.0:答案要誠實(工具數不變仍是 33)

- **按下去做了什麼,答案會說**(015 FR-200 – FR-202):`click`、`double_click`、`triple_click`、`right_click`、
  `computer` 的按壓動作,以及 `browser_batch` 裡的同樣步驟,答案的 `observed` 會多寫出按下去之後 400 ms 觀察時間內
  發生的事:這個分頁換頁(`url` 是新網址)、開了新分頁(`newTabs`,每個寫出分頁 id 與網址,`held: false`——
  不屬於這個 session,要操作得先用 `tabs_claim` 接手)、開始下載(`downloads`,寫法同 `downloads_context`),
  或什麼都沒發生(`observedForMs` 寫出觀察了多久)。按的是有網址的連結卻什麼都沒發生時,答案附一句提示:
  連結按到了,但 400 ms 內沒有換頁、沒開分頁、沒下載,頁面可能自己處理了,先讀頁面或等一下再下結論。
  觀察時間就是原本按完之後的等待,**不會變慢**。
- **頁面沒回應不再被說成 `stale`**(FR-204 – FR-206):頁面 10 秒沒回應時,答案是
  `failed / page-not-responding`,提示說頁面還開著。還沒送出任何東西時,提示是「可以再試一次,或先截圖看看它的狀態」;
  點擊或打字已經送到頁面後才沒回應時,提示是「這個輸入可能已經生效,重送之前先截圖或讀一下頁面」,避免送出按鈕被按兩次。`stale` 只留給
  「頁面已經被換掉」(`stale-reference`)和「分頁已經不在」(`tab-gone`)。
  **已知的 Chromium 行為**:一個分頁先跳到別的網站、再回到原本的網站之後,第一次按下會用 `window.open`
  開新視窗的按鈕,有機會讓那個頁面卡住(沒有 Hallpass、只用 CDP 按也一樣會發生,這不是擴充功能能避免的)。
  以前 agent 要等 30 秒才拿到「沒回應」;現在 10 秒內就會被告知 `page-not-responding`。卡住的分頁可以關掉重開。
- **每一個下載完成都只回報一次**(FR-207 – FR-209):`wait` 等下載完成時,依結束時間先後,
  把這個 session 還沒回報過的下載(完成、失敗或取消)一次回報一個,每個只回報一次;開始等之前就結束的會馬上回報,
  沒有待回報的才會等下一個。別的 session 的下載不會被報給你。
- **batch 裡也能上傳**(FR-210 – FR-215):`file_upload`、`upload_image` 可以當 `browser_batch` 的步驟,
  用的是和單獨呼叫**同一套**檢查(允許資料夾、當下詢問、不記住磁碟機根目錄、主機讀檔、截圖快取、大小上限)。
  需要問資料夾的,會在 batch 的第一步開始之前,依步驟順序一次問一個;任何一個答「拒絕」,整個 batch 什麼都不做,
  答案寫出是第幾步(例如 `step 2: upload-declined`)。同一個 batch 裡拍的截圖不能在同一個 batch 上傳,
  答案會提示在下一次呼叫再上傳。整個 batch 的上傳內容加總太大時回 `batch-upload-too-large`,提示拆成幾次呼叫。
  在問題卡片上按「中斷」或「停止」,和單獨上傳時一樣,batch 一步都不會跑。
- **沒人在等的配對卡片會消失**(FR-216 – FR-219):主機不再等某個 session 的配對答案(等待時間到了,或 session 結束了)
  時,會告訴擴充功能收回那張卡片上的這個 session;沒有 session 在等了,卡片就從側欄移除,「!」徽章也清掉。
  你對卡片的回答只算數給當下還在等的 session。

> **升級提醒**:請**重新安裝主機**(`npm run agent-host:install`,安裝包使用者是 `install.ps1`),
> 並到 `chrome://extensions` **重新載入**擴充功能,先後順序都可以。升級途中主機和擴充功能版本可以不同:
> 新主機要等擴充功能表示看得懂「收回配對」,才會在配對請求上附上新的編號;看不懂的一方就照 0.7.0 的方式運作,
> 不會出錯。連結協定版本不變(仍是 2)。

## 9.6 0.9.0：看得懂的面板（工具數不變仍是 33）

側欄與分頁列改寫的是「說什麼」，按鈕、模式與授權做的事都沒變（016）。完整的側欄說明見 §3。

![0.9.0 的側欄（深色）](../media/016-panel-zh-TW-dark.png)

- **狀態列**（016 FR-223 – FR-225）：「● 已連線 · {n} 個工作階段」，不再寫第一個配對的 agent 名稱；
  配對過的 agent 移到「更多選項」，每一個都有自己的「解除配對」。側欄裡不再有重複的產品名稱標題。
- **工作階段卡片**（FR-226 – FR-234）：標題「agent 名稱 · 專案資料夾」，第二行「{時間} 開始 · 持有 {n} 個分頁：…」，
  內部 ID 收進「技術資訊」。狀態三選一：「正在操作」、「等你回答」、「待命中 · 上次動作：{時間}」。
  按鈕只出現做得到的：「結束工作階段」（一直都在，位置固定）、「中斷這一步」（只在正在操作時）、
  「收回分頁（N）」（只在持有分頁時）。0.8.0 的「停止」、「中斷」、「還我分頁」就是這三個，行為沒變。
- **網站列**（FR-235 – FR-237）：「不問就直接做」改成下拉選單的警示色邊框；勾選框寫「允許讀取 console 與網路紀錄」，
  下面不再多一行「已允許」；撤銷按鈕只寫「撤銷」，無障礙名稱仍帶著網站。
- **分頁群組**（FR-238 – FR-241）：每個工作階段的群組標題是 `Hallpass`，正在操作時是 `⌛ Hallpass`，
  等你回答時是 `🔔 Hallpass`（鈴鐺優先）；連續的呼叫之間相隔不到約 1 秒，沙漏不會閃掉。
  顏色依序從 cyan、green、purple、pink、orange、grey、blue 輪流分配（不用紅色和黃色），整個工作階段不變，
  也是側欄卡片左側顏色條的顏色；工作階段比顏色多時，顏色會照順序重複，卡片標題仍然不同。
  工作階段還你分頁或結束時，群組的標題與顏色會收回（空白標題、灰色），和以前一樣。
  群組標題不翻譯。
- **會跳出對話框的按鍵**（FR-242）：`key`、`type` 的按鍵讓頁面跳出 `alert` / `confirm` / `prompt` 時，
  答案直接帶著那個對話框（和點擊一樣），不會變成 `page-not-responding`，也不用重試。
- **專案名稱從哪裡來**（FR-226）：本機主機在每個工作階段開始時送一次。MCP client 有提供專案根目錄（`roots`）時用第一個
  `file://` 根目錄，否則用主機的工作目錄；只取資料夾的最後一段（最多 64 字），完整路徑**不會**送出，也**不會**寫進任何日誌。
  磁碟機根目錄或使用者家目錄不算專案名稱，卡片改寫開始時間。

> **注意 1**：你自己把某個分頁群組命名成剛好 `Hallpass`（或 `⌛ Hallpass`、`🔔 Hallpass`、`Agent`）時，
> 擴充功能啟動時會把它當成上次留下來的 agent 群組，把標題和顏色清掉（分頁本身不動）。請取別的名字。
>
> **注意 2**：工作階段「等你回答」時，卡片上沒有「中斷這一步」。直接回答那張問題卡（例如按「拒絕」），
> 那一次呼叫就會結束。

> **升級提醒**：請**重新安裝主機**（`npm run agent-host:install`，安裝包使用者是 `install.ps1`），
> 並到 `chrome://extensions` **重新載入**擴充功能，先後順序都可以。專案名稱是新主機送的：
> 主機還是 0.8.0 時，卡片標題寫開始時間（「Claude Code · 14:02 開始」），其他都一樣；
> 重裝主機前就開著的 Claude Code 工作階段也一樣，關掉重開才會出現資料夾名稱；
> 0.9.0 主機配 0.8.0 擴充功能時，新的訊息會被舊擴充功能略過，照 0.8.0 的方式運作。連結協定版本不變（仍是 2）。

## 9.7 0.10.0：工作階段的網站計畫（工具數 33 → 34）

新工具 `propose_sites`（017）：一個任務要跨好幾個網站時，agent 先列出要用的網站（1 – 10 個完整來源，
協定 + 主機 + 連接埠）和用途，也可以附上預定步驟。側欄出現一張「agent 想在這些網站上工作」的卡片，
每個網站一個勾選框（預設全勾），並提醒網頁可能會誘使 agent 要求更多權限——只核准這個任務本來就該用到的網站。

- **只有你能核准**：按「核准勾選的網站」才算數；agent、MCP server、主機傳什麼都無法替你核准。按「拒絕」就什麼都不給。
- **核准了什麼**：只限這一個工作階段（這一個 agent）、只限勾選的網站——點擊、輸入、按鍵、捲動、hover、拖曳、填表、
  對話框按「確定」，以及 `browser_batch` 裡的同樣步驟，都不再每次跳同意卡；設成 `follow-a-plan` 的網站也不再跳計畫卡。
- **照樣會問**：`evaluate`（執行頁面 JavaScript）、上傳檔案、頁面把分頁帶到你沒決定過的網站（§9.3 的跳站確認）。
  清單以外的網站、其他工作階段，行為完全不變；設成 `skip-checks` 的網站本來就不問。
- **什麼時候失效**：工作階段結束、你解除配對這個 agent、瀏覽器關閉（重開不會恢復），或你在工作階段卡片上按「撤回網站計畫」。
  「中斷這一步」和 service worker 重啟不會讓它失效。它**不會**寫進網站清單。
- **卡片與紀錄**：工作階段卡片顯示「網站計畫：{n} 個網站」，可以展開看清單；核准、取代、撤回、結束都會在活動紀錄留一行。
  計畫進行中 agent 再提一次，新卡片會標出哪些「已核准」，核准就取代舊的，拒絕則保留舊的。

> **升級提醒**：主機和擴充功能都要 0.10.0。擴充功能還是舊版時，`propose_sites` 會回答「unavailable」並提示重新載入擴充功能，
> 不跳卡片、不核准任何東西。

## 9.8 0.10.0：兩個瀏覽器不再互搶連線

> **0.11.0 起已被取代**：下面的「一個服務、一個待命」只適用於 0.10.0。0.11.0 讓每個瀏覽器同時服務、由你選 agent
> 用哪一個，待命機制與 `bridge-owner.json` 的待命判斷都拿掉了，見 §9.9。這一節留著，給還在 0.10.0 的人排查。

同一台電腦上兩個瀏覽器（例如 Chrome 和 Edge）都裝了 Hallpass 時，兩邊各自會啟動一個 relay。以前後啟動的 relay
會接手 `bridge.json`，兩個 relay 大約每 7 秒互搶一次，兩邊的 agent 呼叫都逾時。0.10.0 起：先開始服務的 relay
繼續服務，另一個瀏覽器的 relay 待命。

- **怎麼判斷誰在服務**：擴充功能回給 relay 的確認（relay-ack）帶著這次瀏覽器執行的 `browserRunId`；正在服務的
  relay 在 `bridge.json` 旁邊另外寫一個 `%LOCALAPPDATA%\hallpass\bridge-owner.json`（`{relayPid, browserRunId}`）。
  新的 relay 只有在記錄裡的 relay 程序還活著、而且它的連接埠有回應時才待命；記錄過期（程序已經不在、或連接埠
  沒回應）就照常接手。
- **你會看到什麼**：待命那個瀏覽器的側欄說「另一個瀏覽器正在服務你的 agent」；relay 日誌寫 `relay.standby`，
  服務中的寫 `relay.owned`。
- **換瀏覽器**：關掉正在服務的那個，待命的會自動接手（實測約 3 秒），agent 下一通呼叫就到新的瀏覽器；
  不用重啟 Claude Code。
- 兩個瀏覽器都要 0.10.0 的擴充功能（主機也要 0.10.0）。

> **已知的後續項目**：待命的瀏覽器大約每 5–7 秒會重新啟動一次 host，`relay.log` 會一直多出 `relay.started` /
> `relay.standby` 這類行。這不影響服務中的瀏覽器，也不影響 agent 呼叫；只是日誌比較吵。不用時把那個瀏覽器關掉即可。

> **排查**：兩個瀏覽器都開著、agent 卻一直逾時：先看 `bridge-owner.json` 的 `relayPid` 是不是還在跑（工作管理員），
> 再看 `relay.log` 最後幾行是 `relay.owned` 還是兩個 relay 反覆 `relay.started` / `relay.superseded`；後者通常表示
> 有一邊還是舊版擴充功能或舊主機，兩邊都重新載入、重裝主機。

## 9.9 0.11.0：好幾個瀏覽器同時服務，由你決定 agent 用哪一個（工具數 34 → 37）

018 的主題：同一台電腦上好幾個瀏覽器（或同一個瀏覽器的好幾個 profile）都裝了 Hallpass 時，每一個都同時在服務，
不再有人要等另一個關掉。只有一個瀏覽器時，agent 那端什麼都沒變。

**agent 怎麼選瀏覽器**

| 工具 | 做什麼 | 備註 |
|---|---|---|
| `list_browsers {}` | 列出這台電腦上執行 Hallpass 的瀏覽器：`browserId`、名稱、種類、連上的時間、哪一個是目前的 | 不必配對；不列分頁或任何頁面資訊 |
| `select_browser {browserId}` | 為這個 session 選一個已連線的瀏覽器，並替這個 agent 記住 | 在那個瀏覽器還沒配對時，下一通呼叫照常跳配對卡；沒連線的 id 回 `browser-not-chosen` 附清單 |
| `request_browser_choice {}` | 每個能顯示的瀏覽器側欄都跳出「要讓 {agent} 使用這個瀏覽器嗎？」；先按「使用這個瀏覽器」的那一個就被選中 | 每個都按「不是這個」或 120 秒沒人回答：回 `{chosen:false}`，原本的選擇不變；舊版擴充功能的瀏覽器跳過 |

- **Hallpass 絕不替你挑**：兩個以上的瀏覽器在服務、這個 agent 還沒選過時，第一通瀏覽器工具回 `browser-not-chosen`，
  附每個瀏覽器的 id 與名稱，提示 agent 去問使用者。
- **選擇記在 agent 上**：存在 `%LOCALAPPDATA%\hallpass\choices\`，同一個 agent 之後的 session 都用它；那個瀏覽器
  沒開時，呼叫回 `browser-not-chosen`，不會自動換到別的瀏覽器。session 開始呼叫之後就綁在那個瀏覽器上，它中途
  關掉就回 `browser-disconnected`。
- **同意是各瀏覽器分開的**：配對、網站模式、網站計畫、跳站與上傳的決定都在各自的瀏覽器裡；一個瀏覽器的核准
  從來不會讓 agent 在另一個做任何事。截圖的 `imageId` 也記著是在哪個瀏覽器拍的，不能拿到另一個瀏覽器上傳。

**側欄與名稱**

- 每個 profile 第一次執行時產生自己的瀏覽器 id（存在那個 profile 的擴充功能儲存區），之後一直用同一個。
- 預設名稱就是瀏覽器種類：Chrome、Edge、Brave、Chromium；同一種有兩個時，第二個叫「Chrome 2」。在側欄
  「這個瀏覽器：{名稱}」旁按「重新命名」改成好認的名字（1–40 字），agent 的清單立刻跟著變。
- 其他瀏覽器只顯示數量（「另有 1 個瀏覽器已連線」），不顯示它們的名稱或狀態。

**底下怎麼接（給排查用）**

- 每個瀏覽器的 relay 只寫自己那一份 `%LOCALAPPDATA%\hallpass\browsers\<browserId>.json`（埠、token、名稱、種類）；
  `mcp-server.js` 在初始化、每次撥號、每通呼叫時決定用哪一個瀏覽器，只撥那一個的埠——路由就是「接哪一條 socket」，
  relay 裡沒有新的政策。
- 舊的 `bridge.json` 仍由其中一個 relay 寫，給還沒重開的舊版 MCP server 用。0.10.0 的待命（relay-standby）已經拿掉。
  連結協定仍是第 2 版。
- 升級途中：沒重新載入的擴充功能，清單上叫「Browser」、跳不出選擇卡；還在用升級前主機的瀏覽器叫
  「Browser (older Hallpass)」，重開瀏覽器即可。兩種都還能用，各算一個瀏覽器。

**同一版的其他修正（017 後續）**

- 點擊或拖曳的座標上找不到東西（`target-not-located`）時，答案提示先截圖或改用 `ref`，不要猜座標。
- 網站計畫卡上取消勾選的網站，被別的問題卡暫時佔走卡位再交回時不會重設。
- 國際化網域在卡上顯示成 Unicode，旁邊附 ASCII（punycode）寫法。
- 工作階段卡只對核准它的那個 agent 顯示網站計畫。

> **升級提醒**：重新安裝主機，並在每一個裝了 Hallpass 的瀏覽器重新載入擴充功能；已經開著的 MCP client
> 要關掉重開才會拿到這三個新工具。

## 9.10 0.11.1：可靠性修正（工具數不變仍是 37）

- **瀏覽器找不到 `node` 時，主機也能啟動**：主機啟動器（`%LOCALAPPDATA%\hallpass\native-host.cmd`）改用安裝時
  那個 Node.js 的**完整路徑**執行，找不到那個檔案才改用 `PATH` 上的 `node`。起因：從終端機開的瀏覽器，交給主機的
  環境裡 `PATH` 有時找不到 Node.js，主機一啟動就結束，側欄只顯示沒有 agent 連線。所以在重新安裝主機之前，
  主機會一直用安裝當時的 Node.js；換 Node 版本或換版本管理工具之後，要重跑 `npm run agent-host:install`
  （安裝包使用者是 `install.ps1`）。
- **Microsoft Edge：`tabs_create` 之後馬上 `navigate` 不再逾時**：新分頁還沒開始載入自己的頁面時，Edge 會丟掉
  第二次導覽；現在 `navigate` 會先等新分頁載入第一個頁面（最多 5 秒，算在原本 25 秒的時限內）。等待期間分頁
  被關掉，回 `stale / tab-gone`。
- **撤回的配對請求，卡片會從側欄消失**，即使瀏覽器的擴充功能儲存區回應很慢也一樣。

> **升級提醒**：**重新安裝主機**（新的啟動器是安裝時寫入的；`npm run agent-host:install`，安裝包使用者是
> `install.ps1`），再到 `chrome://extensions` **重新載入**擴充功能。

## 9.11 019:側欄對話與 broker(0.13.0 起;工具數不變仍是 37)

> **0.29.0 起(spec 044)**:側欄只留 **Usher**。Claude Code 與 Hermes 不再出現在側欄(Codex、DeepSeek 在 0.28.0 就已離開);
> 它們照舊走 MCP 路線,在終端機或編輯器裡用上面第 1–8 節的步驟連到你的瀏覽器。下面這一節描述的是 019 當時的設計,
> 凡提到 Claude Code / Codex 在面板裡對話、選 agent、預設 agent、啟用開關、轉接器下載的地方,現在都只剩 Usher 一個。
> 升級後主機啟動時會自動把這些 agent 在面板裡留下的對話從清單移除(只清 Hallpass 的索引,agent 自己的紀錄不動)、
> 刪掉 Hallpass 為它們留下的 `agents\claude-code` 等資料夾,擴充功能也會清掉舊的 agent 選擇設定。

側欄多了一個「對話」分頁:你直接和側欄裡的 **Usher**(專為側欄做的、只能用瀏覽器工具的 agent;第一次使用要先下載並登入,卡片會一步一步帶你)對話,不必切到終端機。
原本的側欄內容整個搬進第二個分頁「連線與網站」;外部 agent 的配對卡、同意卡、計畫卡、問題卡仍疊在兩個分頁
的上面。006 的「側欄不聊天」只對外部 agent 還成立(006 變更紀錄有註記)。使用者看到的說明在 README 的
「Talk to your agent in the side panel」,隱私面的說明在 `PRIVACY.md`。

**多了哪些程序**

```
側欄 ──▶ service worker ──native messaging──▶ relay(native-host.js)──loopback──▶ broker(broker.js)──ACP/stdio──▶ Usher
                                                      │                                │
                                          每個瀏覽器一個 relay                 每個「瀏覽器執行期」一個 broker
                                                                              (另外啟動 mcp-server.js 給 agent 用瀏覽器)
```

- **broker 屬於瀏覽器的這一次執行,不屬於某個 relay**:Chrome 會把 worker 與 native host 一起換掉,所以 relay 在收到
  擴充功能的 ack 時,先讀 `brokers\<browserId>.json`:同一次執行的 broker 還活著就**接手**(不重啟、agent 不受影響),
  否則啟動新的 broker,用 stdin 交給它一次性的密語(不放環境變數、不放引數、不寫檔案),sidecar 只存密語的 SHA-256。
  broker 用 `role: "broker"` 加密語向 relay 打招呼才被接受;密語不對就拒絕。
- **殺不掉的程序**:broker 啟動後**第一件事**是用 koffi 建一個 Windows 的 kill-on-close job 並把自己放進去,
  之後它啟動的所有東西(轉接器、你的 CLI、它們的子程序,包括 `cmd.exe` 與 detached 的孫程序)都在這個 job 裡;
  broker 以任何方式結束(含被 `taskkill /F`),Windows 會把整棵樹收掉。建不起 job 就**不跑**(寫 `broker.job-failed`
  後結束),不會在沒有保護的情況下啟動 agent。
- **生命週期**:relay 消失(worker 重啟)時 broker 每秒重撥一次、最多 **15 秒**,等到同一次執行的新 relay 就接回去;
  等不到、或發現另一次執行的 relay(= 瀏覽器重開過),就在 3 秒內優雅關閉 agent 並退出,job 兜底。
  閒置 **10 分鐘**的 agent 會被停掉,下一則訊息再叫回來;同時最多 **3 個** agent,第 4 個會停掉閒置最久的。
- **agent 用瀏覽器**:broker 把 Hallpass 自己的 `mcp-server.js`(和 `broker.js` 放在同一個資料夾)當作 MCP server 交給
  agent,用 broker 的 node 執行;面板 agent 不需要逐個對話配對,只要面板上那一次「允許側欄 agent 使用這個瀏覽器」
  (在設定頁「側欄 Usher」分頁的「讓側欄的代理程式使用瀏覽器工具」可以收回,每個瀏覽器各自一份)。網站模式與同意和外部 agent **共用**,網站列會寫最後一次是誰改的。

**`%LOCALAPPDATA%\hallpass\` 底下多了什麼**

| 路徑 | 內容 | 備註 |
|---|---|---|
| `conversations.json` | 對話索引:標題(第一則訊息的第一行,最多 120 字)、agent、資料夾、模式、上次使用時間、agent 自己的 session id | 最多 50 筆、30 天;**不含對話內容**(內容只在 broker 記憶體裡,執行中每個對話最多 256 KB,供重新開側欄時回放;重播歷史靠 agent 自己的紀錄) |
| `folders.json` | 你加進清單的專案資料夾 | 只能從 Windows 資料夾對話框加 |
| `conversation-consent\<browserId>.json` | 這個瀏覽器的「允許側欄 agent 使用」同意 | 每個瀏覽器一份 |
| `agents\<agent>\<轉接器版本>\` | 第一次使用時下載的轉接器 | 下載中是 `.staging-<隨機>`,成功才改名,失敗或 broker 當掉都會清掉 |
| `scratch\<conversationId>\` | 沒指定資料夾的對話的工作資料夾 | **Hallpass 永遠不自己刪**(agent 可能在裡面寫了檔案) |
| `brokers\<browserId>.json` | broker 的 sidecar:pid、瀏覽器執行 id、密語的 SHA-256、開始時間 | relay 寫、broker 結束時移除 |
| `broker.log`(`broker.log.1`) | broker 日誌 | 超過 5 MB 輪替一次 |

- **Usher 怎麼下載**:第一次使用,新對話先以一張卡片說明要下載什麼(約 19 MB)、等你按「下載」。下載
  由**安裝時的那個 Node.js 隨附的 `npm.cmd`** 執行 `npm ci --omit=optional --ignore-scripts --no-audit --no-fund`,
  依據 zip 內的 `host\agents\usher\package.json` 與 `package-lock.json`:每個檔案都照 lockfile 的 integrity 驗證、
  不跑任何安裝腳本、版本固定(版本就是 lockfile 裡的那個,以 `packages/agent-host/src/broker/agents.ts` 為準)。
  請求去 `registry.npmjs.org`(你的 npm 另有設定時依你的設定)。Hallpass 不自己寫下載或雜湊程式。
  下載完要在終端機登入一次模型供應商(卡片上有指令可複製),Hallpass 不問、不存金鑰。
  (019 當時下載的是 Claude Code、Codex 的轉接器,驅動你已安裝的 CLI;那兩個已不在側欄。)
- **日誌**:`broker.log` 只記穩定代碼與 pid,不記對話內容,也不記密語;帶細節的行會先過同一個遮蔽器(網址裡的帳密、
  長得像 token 的長字串)。常見代碼:`broker.started`、`broker.job-ready`、`broker.job-failed`、`broker.secret-missing`、
  `broker.arguments-invalid`、`broker.agent-started`、`broker.crashed`。agent 自己的 stderr 預設不顯示。
- **安裝包**(`npm run package`):zip 的 `host\` 多了 `broker.js`、`node_modules\koffi`(只含 win32-x64 的預建檔,
  共 8 個檔案;koffi 的原生檔無法打包進 `broker.js`,所以是 external)和 `agents\usher` 兩個檔
  (`package.json`、`package-lock.json`)。`install.ps1` 缺任何一個都會在動手前停下來;`uninstall.ps1` 會刪
  `conversations.json`、`folders.json`、`agents\`、`brokers\`、`broker.log`(含 `.1`)、`conversation-consent\`,
  但**保留 `scratch\`**(連 `-Purge` 也不刪),並印出它的位置。有檔案被占用(Chrome 還開著)而刪不掉時只提醒,
  關掉 Chrome 後再跑一次。
- **升級**:這一版需要新的主機(`broker.js` 是新的入口)與新的擴充功能,**重新安裝主機並重新載入擴充功能**。
  主機太舊時對話分頁會寫「Hallpass host 太舊」;連線協定版本不變(仍是 2)。

**疑難排解(019)**

| 現象 | 先看 | 處理 |
|---|---|---|
| 對話分頁說主機太舊(`host-outdated`) | `%LOCALAPPDATA%\hallpass\native-host.cmd` 指向的是不是舊的 checkout / 舊的解壓縮資料夾 | 重新安裝主機(`install.ps1` 或 `npm run agent-host:install`),再重新載入擴充功能 |
| 對話分頁說連不到 helper(`broker-unavailable`) | `broker.log` 最後幾行:`broker.job-failed`(建不起 job)、`broker.secret-missing`(relay 沒交密語)、`broker.arguments-invalid`;`brokers\` 裡的 sidecar;`relay.log` | job 失敗時附 `broker.log` 與 Windows 版本回報(不啟動 agent 是刻意的);sidecar 指向已不存在的 pid 時,重開瀏覽器 |
| 新對話顯示 Usher 的卡片而不是歡迎畫面 | 卡片上寫的是「需要下載」還是「需要登入」 | 照卡片:按下載;或在終端機執行卡片上的登入指令,再按「再檢查一次」;Hallpass 不替你登入 |
| Usher 下載失敗 | `agents\<agent>\` 底下是否還有 `.staging-*`(不該有);`npm.cmd` 是否在 Node.js 旁邊(`where npm`);公司 proxy / 內部 registry 設定(`npm config get registry`) | 按「再試一次」;失敗時不留半成品 |
| 說三個 agent 都在忙 | 有沒有三個對話都在跑 | 等一個做完或按「停止」 |
| 說這個對話在另一個瀏覽器執行中(`in-use-elsewhere`) | 另一個瀏覽器的側欄 | 同一個對話一次只能在一個瀏覽器裡跑;到那邊停掉,或另開對話 |
| 說需要先同意(`consent-needed`) | 設定頁「側欄 Usher」分頁的「讓側欄的代理程式使用瀏覽器工具」是不是被關掉 | 打開它,或在下一次啟動對話時再同意一次 |
| 關了瀏覽器之後還有 agent 程序 | `Get-CimInstance Win32_Process` 找 `broker.js` 與它的子程序 | 設計上不該有(SC-136);有的話附 `broker.log` 回報,並先 `Stop-Process` 掉 |

## 10. 跑驗收(工程)

- **側欄對話的 gate(019)**:`tests/e2e/packaged/agent-conversation.spec.ts` 不用真的 agent,而是讓 broker 跑
  `tests/harness/fake-acp-agent.ts`。要在**瀏覽器程序**的環境設 `HALLPASS_TEST_MODE=1`、
  `HALLPASS_BROKER_TEST_AGENT`(JSON argv)與可選的 `HALLPASS_BROKER_TEST_IDLE_MS`,再加上上面的私有
  `LOCALAPPDATA` 與 `HALLPASS_FOREIGN_AGENT_SERVERS=allow`;沒有 `HALLPASS_TEST_MODE=1` 時這兩個變數一律不生效,
  所以裝好的主機不可能被指到假 agent。詳見 `CONTRIBUTING.md` 與 `specs/019-side-panel-agent/quickstart.md` §3。

- **附著模式的 gate**(`HALLPASS_CDP_ENDPOINT`):008 新增
  `tests/e2e/packaged/agent-recording.spec.ts`(錄製、覆蓋圖、worker 被殺、200 張上限、下載被拒)與
  `tests/e2e/packaged/agent-dialogs.spec.ts`(三種模式的對話框、離開提示),外加
  `agent-window-restore.spec.ts`。截圖用的
  `agent-guide-shots.spec.ts` 預設跳過,要 `HALLPASS_PANEL_SHOTS=1` 才跑。
- **驗收探針**(`claude -p --model sonnet` 當呼叫端):`tests/acceptance/probe-004/scenarios/`
  的 **S9**(`s9-recording`)與 **S10**(`s10-dialogs`);報告在 `…/probe-004/reports/`。
- **不佔用 owner 的 Chrome 就能跑 gate 的做法**(私有 `LOCALAPPDATA`):用一個獨立的
  `LOCALAPPDATA` 目錄同時啟動**瀏覽器**與 **runner**,瀏覽器的 native host 會把 relay 記錄寫進那個
  目錄,這次跑的 `mcp-server.js` 也只讀那裡,機器上其他 Claude Code session 的 server(讀的是平常
  那份記錄)就碰不到這個瀏覽器。這是 `HALLPASS_FOREIGN_AGENT_SERVERS=allow` 唯一允許的情況——runner 的
  `LOCALAPPDATA` 不可以是使用者預設的那個,fixture 會擋(`tests/e2e/fixtures/packaged-extension.ts`)。
  ```powershell
  $env:LOCALAPPDATA="<某個私有目錄>\gate-localappdata"      # 瀏覽器與 runner 共用的私有目錄
  $env:HALLPASS_CDP_ENDPOINT="http://127.0.0.1:9222"; $env:HALLPASS_LOCALE="en-US"
  $env:HALLPASS_FOREIGN_AGENT_SERVERS="allow"
  npx playwright test --config playwright.extension.config.ts tests/e2e/packaged/agent-recording.spec.ts --reporter=list
  ```
  瀏覽器要載入 `apps/extension/dist/agent`(gate 會比對,版本不符直接停)。
  下載相關的 journey 會先把瀏覽器的下載行為改回 `default`:Playwright 會把它附著的瀏覽器的每個下載
  改名成 GUID 丟進自己的 artifacts 目錄,那樣就證不了「檔案用 agent 要的名字存下來」。
  對話框的 journey 收尾一定要把對話框關掉——沒人回答的原生對話框會讓下一次 `connectOverCDP` 卡住。
- **0.8.0 的驗收**(`specs/015-honest-answers/coverage.md`,Chromium 151 附著模式):`npm test` 1507 通過、
  `npm run test:contract` 249 / 249;新 gate `agent-press-outcomes`、`agent-false-stale`(20 輪)、`agent-downloads`、
  `agent-batch-upload` 3 / 3、`agent-pairing-withdraw` 2 / 2 全綠;`npm run package` 產出 `release/hallpass-0.8.0.zip`。
  正式版 Chrome 153 / Edge 的實機跑留給 owner。
- **0.9.0 的驗收**(`specs/016-readable-panel/coverage.md`):`npm test` 1585 通過、`npm run test:contract` 256、
  snapshot 654;新 gate `agent-panel-016` 全綠,側欄截圖 zh-TW 與 en-US 兩種語系都拍了。owner 檢查後的兩個小修正
  (卡片第二行不重複開始時間、上傳資料夾說明)之後 `npm test` 1587 通過;正式版 Chrome 154 上全部 `agent-*` gate
  62 通過 / 2 依設計跳過 / 0 失敗(第一輪會撞到 20 分鐘的總上限,沒跑到的 spec 再補跑)。0.9.0 已在公開 repo 發布
  (tag v0.9.0,release 附 `hallpass-0.9.0.zip`)。
- **0.10.0 的驗收**(`specs/017-session-site-plan/coverage.md`):新 gate 4 / 4 全綠,全部 `agent-*` 回歸 66 通過 / 0 失敗;
  正式版 Chrome 154 上 gate 4 / 4、驗收探針 S17(三個網站的任務,agent 應該只提一次計畫)通過。兩個瀏覽器的待命與
  接手在實機上驗過。release 附 `hallpass-0.10.0.zip`(v0.10.0)。
- **0.11.0 的驗收**(`specs/018-multi-browser-selection/coverage.md`):`npm test` 1871 通過、`npm run test:contract`
  293 / 293(含 zip);兩個瀏覽器的 gate `agent-multi-browser` 8 / 8(附著模式用 `HALLPASS_CDP_ENDPOINTS` 同時接兩個
  Chromium);全部 `agent-*` 回歸(T513)完成;驗收探針 S18(兩個瀏覽器,agent 選使用者指名的那個)通過。Edge 實機
  驗證(010)也在這一輪補上。三次審查(架構、安全、最終)的發現全部套用。release 附 `hallpass-0.11.0.zip`(v0.11.0)。
- **0.11.1 的驗收**:`npm test` 1881 通過、contract 293 / 293(含 zip);Edge 154 實機:新分頁導覽 12 / 12(修前 6 / 12)、
  `agent-transitions` 1 / 1、`agent-pairing-withdraw` 2 / 2;啟動器在「`PATH` 只有瀏覽器資料夾」的環境實測舊版失敗、
  新版成功;兩次審查通過。release 附 `hallpass-0.11.1.zip`(v0.11.1)。

## 11. 工作方式(踩過兩次就停)

owner 2026-09-18 的規則,008 全程適用,寫在這裡是因為它省下的時間比任何一個技巧都多:
**一件事失敗兩次就不試第三次**。停下來,回去讀參考套件或在 gate 上**取一個量測**,把結果寫成
行為分析(私有存檔;公開摘要是 `docs/design-notes.md`)的一個新章節,再用那份證據重新交代任務。
「換個猜法再試一次」正是這條規則要擋掉的事。任何缺陷或設計問題,先讀已安裝的參考套件(clean room:
只讀行為,不抄任何識別字或程式碼),再動手。

---

開發從 2026-09-19 起在公開 repo 繼續:<https://github.com/norton77930/hallpass>。原私有 repo 只作存檔。
本手冊適用 Hallpass 0.13.0(2026-10-19)。
