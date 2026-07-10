# check_bus - バスキャンセル待ち監視ツール

J-BUS高速バスの空席状況を定期チェックし、キャンセルが出たらDiscordに通知します。

## セットアップ

```bash
git clone https://github.com/hiyaha/check_bus.git
cd check_bus
npm install
npx playwright install chromium
```

## 使い方

```bash
# Discord Webhook URLを設定して実行
DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/xxxxx/xxxxx" npm start
```

## 環境変数

| 変数名 | 説明 | デフォルト |
|--------|------|-----------|
| `DISCORD_WEBHOOK_URL` | Discord Webhook URL (必須) | なし |
| `BUS_URL` | 監視対象のJ-BUSページURL | 仙台行き 7/12 |
| `CHECK_INTERVAL` | チェック間隔 (分) | 3 |

## Discord Webhook URLの取得方法

1. Discordサーバーの設定を開く
2. 「連携サービス」>「ウェブフック」
3. 「新しいウェブフック」を作成
4. 通知を送りたいチャンネルを選択
5. 「ウェブフックURLをコピー」
