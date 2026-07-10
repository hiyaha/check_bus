const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const CONFIG = {
  url: process.env.BUS_URL || "https://secure.j-bus.co.jp/hon/Route/Highway?gpcd=040003&rocd=0001&dtym=202607&dtdd=12",
  discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL || "",
  intervalMinutes: parseInt(process.env.CHECK_INTERVAL || "3", 10),
  stateFile: path.join(__dirname, "last_state.json"),
};

async function fetchBusData() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(CONFIG.url, { waitUntil: "networkidle", timeout: 30000 });

    const buses = await page.evaluate(() => {
      const rows = document.querySelectorAll("table.rosenTable tbody tr");
      const results = [];

      for (const row of rows) {
        const cells = row.querySelectorAll("td");
        if (cells.length < 3) continue;

        const departure = (cells[0]?.textContent || "").trim();
        const arrival = (cells[1]?.textContent || "").trim();
        const busName = (cells[2]?.textContent || "").trim();

        // 空席状況: img alt, テキスト, or class名から判定
        const statusCell = cells[cells.length - 1] || cells[3];
        const statusImg = statusCell?.querySelector("img");
        const statusLink = statusCell?.querySelector("a");
        let status = "";
        let bookingUrl = "";

        if (statusImg) {
          status = statusImg.alt || statusImg.title || "";
        }
        if (!status) {
          status = (statusCell?.textContent || "").trim();
        }
        if (statusLink) {
          bookingUrl = statusLink.href || "";
        }

        if (departure) {
          results.push({ departure, arrival, busName, status, bookingUrl });
        }
      }

      // rosenTable が見つからない場合、別のテーブル構造を試す
      if (results.length === 0) {
        const allTables = document.querySelectorAll("table");
        for (const table of allTables) {
          const trs = table.querySelectorAll("tr");
          for (const tr of trs) {
            const tds = tr.querySelectorAll("td");
            if (tds.length < 3) continue;

            const text = tr.textContent || "";
            const timeMatch = text.match(/(\d{1,2}:\d{2})/);
            if (!timeMatch) continue;

            const imgs = tr.querySelectorAll("img");
            let status = "";
            for (const img of imgs) {
              const alt = img.alt || "";
              if (alt.includes("○") || alt.includes("×") || alt.includes("△") ||
                  alt.includes("空席") || alt.includes("満席") || alt.includes("残") ||
                  alt.includes("maru") || alt.includes("batu") || alt.includes("sankaku")) {
                status = alt;
                break;
              }
            }
            if (!status) {
              if (text.includes("○") || text.includes("×") || text.includes("△")) {
                status = text.match(/[○×△]/)?.[0] || "";
              }
            }

            const link = tr.querySelector("a[href*='Seat'], a[href*='seat'], a[href*='Reserve'], a[href*='reserve']");
            results.push({
              departure: timeMatch[0],
              arrival: "",
              busName: (tds[1]?.textContent || "").trim().substring(0, 50),
              status: status || (tds[tds.length - 1]?.textContent || "").trim(),
              bookingUrl: link?.href || "",
            });
          }
        }
      }

      return results;
    });

    const pageText = await page.evaluate(() => document.body.innerText);

    // 初回はスクリーンショットとHTMLを保存（デバッグ用）
    const screenshotFile = path.join(__dirname, "debug_screenshot.png");
    const htmlFile = path.join(__dirname, "debug_page.html");
    if (!fs.existsSync(screenshotFile)) {
      await page.screenshot({ path: screenshotFile, fullPage: true });
      const rawHtml = await page.content();
      fs.writeFileSync(htmlFile, rawHtml);
      console.log(`デバッグ用ファイルを保存しました: ${screenshotFile}, ${htmlFile}`);
    }

    return { buses, pageText };
  } finally {
    await browser.close();
  }
}

function isAvailable(status) {
  if (!status) return false;
  const s = status.toLowerCase();
  if (s.includes("○") || s.includes("maru")) return true;
  if (s.includes("△") || s.includes("sankaku") || s.includes("残")) return true;
  if (s.includes("空席あり")) return true;
  // 予約可能リンクがある場合も空席ありと判定
  return false;
}

function isSoldOut(status) {
  if (!status) return false;
  const s = status.toLowerCase();
  if (s.includes("×") || s.includes("batu") || s.includes("batsu")) return true;
  if (s.includes("満席")) return true;
  if (s.includes("sold") || s.includes("full")) return true;
  return false;
}

function loadLastState() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG.stateFile, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state) {
  fs.writeFileSync(CONFIG.stateFile, JSON.stringify(state, null, 2));
}

async function sendDiscordNotification(message) {
  if (!CONFIG.discordWebhookUrl) {
    console.log("[Discord未設定] 通知内容:", message);
    return;
  }

  const res = await fetch(CONFIG.discordWebhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: message,
      username: "バスキャンセル監視bot",
    }),
  });

  if (!res.ok) {
    console.error("Discord通知失敗:", res.status, await res.text());
  } else {
    console.log("Discord通知送信完了");
  }
}

async function check() {
  const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  console.log(`\n[${now}] チェック中...`);

  let data;
  try {
    data = await fetchBusData();
  } catch (e) {
    console.error("ページ取得エラー:", e.message);
    return;
  }

  const { buses, pageText } = data;

  if (buses.length === 0) {
    console.log("バス情報を取得できませんでした。ページ構造が変わった可能性があります。");
    console.log("ページテキスト（先頭500文字）:\n", pageText.substring(0, 500));
    return;
  }

  console.log(`${buses.length}便の情報を取得しました:`);

  const lastState = loadLastState();
  const newState = {};
  const notifications = [];

  for (const bus of buses) {
    const key = `${bus.departure}_${bus.busName}`;
    const prevStatus = lastState[key];
    newState[key] = bus.status;

    const available = isAvailable(bus.status) || bus.bookingUrl;
    const wasUnavailable = prevStatus && isSoldOut(prevStatus);

    const mark = available ? "🟢" : "🔴";
    console.log(`  ${mark} ${bus.departure} ${bus.busName} [${bus.status}]`);

    if (available && wasUnavailable) {
      notifications.push(bus);
    }
  }

  saveState(newState);

  if (notifications.length > 0) {
    const lines = notifications.map((b) => {
      const link = b.bookingUrl ? `\n    予約: ${b.bookingUrl}` : "";
      return `  🚌 ${b.departure} ${b.busName} → ${b.status}${link}`;
    });

    const message =
      `🎉 **キャンセルが出ました！**\n\n` +
      lines.join("\n") +
      `\n\n🔗 ${CONFIG.url}`;

    console.log("\n" + message);
    await sendDiscordNotification(message);
  } else {
    console.log("新たなキャンセルはありません。");
  }
}

async function main() {
  console.log("=== バスキャンセル待ち監視ツール ===");
  console.log(`URL: ${CONFIG.url}`);
  console.log(`チェック間隔: ${CONFIG.intervalMinutes}分`);
  console.log(`Discord通知: ${CONFIG.discordWebhookUrl ? "有効" : "未設定 (DISCORD_WEBHOOK_URL を設定してください)"}`);
  console.log("");

  await check();

  setInterval(check, CONFIG.intervalMinutes * 60 * 1000);
  console.log(`\n${CONFIG.intervalMinutes}分ごとに自動チェックします。Ctrl+C で停止。`);
}

main().catch(console.error);
