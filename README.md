# Switch 接口地圖

機櫃 2.5D 視圖，記錄每台 Switch／配線架的每個 port 接到哪裡。整張圖存在伺服器的 SQLite，打開網頁就能直接編輯，不用另外登入（外部連線由 Cloudflare Access 把關）。

- 前端：`public/index.html`（單一檔案，純 HTML/CSS/JS）
- 後端：`server.js`（Node.js 22，只用內建的 `node:http` 和 `node:sqlite`，沒有 npm 套件）
- 資料：Docker volume `spm-data` 裡的 `switch-port-map.db`，每次儲存都會留一份舊版本（預設保留最近 500 版）

## 在 VM 裡安裝

以下在 Ubuntu 24.04 VM（192.168.200.4）裡執行。

### 1. 裝 Docker

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-v2 git
sudo usermod -aG docker $USER   # 登出再登入後生效
```

### 2. 拿到程式碼（私有 repo，用唯讀的 Deploy key）

```bash
ssh-keygen -t ed25519 -C "switch-port-map-vm" -f ~/.ssh/id_ed25519 -N ""
cat ~/.ssh/id_ed25519.pub
```

把印出來的那一行加到 GitHub：repo → Settings → Deploy keys → Add deploy key，不要勾 Allow write access。然後：

```bash
git clone git@github.com:Roy0702/switch-port-map.git
cd switch-port-map
```

### 3. 建 Cloudflare Tunnel，把 token 放進 `.env`

Cloudflare Zero Trust → Networks → Tunnels → Create a tunnel → 選 Cloudflared → 名稱填 `switch-port-map`。
複製畫面上指令裡 `--token` 後面那一長串，然後：

```bash
cp .env.example .env
nano .env        # 填成 TUNNEL_TOKEN=剛才複製的那一串
chmod 600 .env
```

同一個 tunnel 的 Public Hostname 加一筆：

| 欄位 | 填 |
|---|---|
| Subdomain | `switch` |
| Domain | `tw-roy.com` |
| Service | `HTTP`，`app:3000` |

### 4. 啟動

```bash
docker compose up -d --build
docker compose ps          # app 要是 healthy，tunnel 要是 running
```

內網直接開 http://192.168.200.4 ，外部開 https://switch.tw-roy.com 。

### 5. Cloudflare Access（IP 或 Gmail 其中一個符合就能進）

Zero Trust → Access → Applications → Add an application → Self-hosted：

- Application domain：`switch.tw-roy.com`
- 登入方式：One-time PIN（寄驗證碼到 Gmail），或已經設好的 Google 登入

Policy 加兩條：

1. **公司 IP 直接放行**：Action 選 `Bypass`，Include → IP ranges → `118.163.153.201/32`
2. **白名單 Gmail**：Action 選 `Allow`，Include → Emails → 填允許的 Gmail（之後要加人就加在這裡）

> 注意：Action 用 `Allow` 的規則一定要先登入，所以公司 IP 要用 `Bypass` 才會免登入。

## 日常

更新程式：

```bash
cd ~/switch-port-map && git pull && docker compose up -d --build
```

備份目前整張圖（JSON）：

```bash
curl -o switch-port-map-$(date +%F).json http://localhost/api/backup
```

每天自動備份（`crontab -e` 加一行，保留在 `~/backups`）：

```
0 3 * * * mkdir -p ~/backups && curl -s -o ~/backups/switch-port-map-$(date +\%F).json http://localhost/api/backup && find ~/backups -name '*.json' -mtime +60 -delete
```

看舊版本：`http://localhost/api/history` 列出最近 100 版，`http://localhost/api/history/版本號` 取出那一版的資料。

## 多人同時編輯

每次儲存都帶版本號。如果別人在你之前存了，伺服器會拒絕你這次的儲存，頁面會載入最新版本並提示你重做剛才那一步。頁面每 15 秒會檢查一次有沒有別人的更新。

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/state` | 目前整張圖 `{version, S}` |
| PUT | `/api/state` | 存檔，body `{version, S}`，版本不對回 409 |
| GET | `/api/version` | 目前版本號 |
| GET | `/api/backup` | 下載備份 JSON |
| GET | `/api/history` | 最近 100 個舊版本 |
| GET | `/api/history/:v` | 某一版的資料 |
| GET | `/healthz` | 健康檢查 |
