/**
 * The four make-believe sites the README media are shot on (`tests/e2e/packaged/agent-readme-shots.spec.ts`).
 *
 * `shop.example`, `docs.example`, `forms.example` and `bank.example` are reserved names (RFC 2606) that no
 * real site can ever answer to, so a picture shows a believable address without naming anyone. One HTTPS
 * server answers all four by their `Host` header; the test browser is started with
 * `--host-resolver-rules="MAP *.example 127.0.0.1:<port>"` (`readme-shots-browser.mjs`), so the address bar
 * of a real tab says `https://shop.example/` and no port. The pages are written in the browser's language
 * (`Accept-Language`: zh-TW or English).
 *
 * Not a product fixture: it lives beside `page-fixtures.ts` and shares nothing with it but the test TLS leaf.
 */
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const README_SITES_PORT = 19450;
export const README_SITES = ["shop.example", "docs.example", "forms.example", "bank.example"] as const;
export type ReadmeSite = (typeof README_SITES)[number];

const PFX_PASSPHRASE = "hallpass-test";
const here = dirname(fileURLToPath(import.meta.url));

/** The test TLS leaf: this checkout's `.test-pki`, or the main checkout's when this is a worktree under it. */
function leafPath(): string {
  const candidates = [
    process.env.HALLPASS_TEST_PFX,
    resolve(here, "..", "..", ".test-pki", "leaf.pfx"),
    resolve(here, "..", "..", "..", "..", "..", ".test-pki", "leaf.pfx"),
  ];
  const found = candidates.find((candidate): candidate is string => typeof candidate === "string" && existsSync(candidate));
  if (found === undefined) throw new Error("readme-sites: no .test-pki/leaf.pfx (run npm run test:certs:install, or set HALLPASS_TEST_PFX)");
  return found;
}

type Copy = Record<string, string>;

const EN: Copy = {
  lang: "en",
  shopTitle: "Harbor & Pine - Pour-over set",
  shopBrand: "Harbor & Pine",
  shopNav: "Kitchen · Tea & coffee · Gifts",
  shopProduct: "Ceramic pour-over set",
  shopBlurb: "Hand-glazed dripper, server and two cups. Dishwasher safe.",
  shopPrice: "$48.00",
  shopQty: "Quantity",
  shopShip: "Free delivery in 3 to 5 days",
  shopTotal: "Total",
  shopOrder: "Place order",
  shopDone: "Order placed. Confirmation A-1042.",
  docsTitle: "Parcel API - Rate limits",
  docsBrand: "Parcel Docs",
  docsNav: "Guides · API reference · Changelog",
  docsSearch: "Search the docs",
  docsH1: "Rate limits",
  docsP1: "Every API key can make 600 requests a minute. When a request is over the limit the API answers with status 429 and a Retry-After header.",
  docsP2: "Back off for the number of seconds the header gives, then try again. Batch endpoints count as one request for each call, not for each item.",
  docsCode: "curl https://api.parcel.example/v2/shipments -H 'Authorization: Bearer $KEY'",
  formsTitle: "Studio Larch - Request a quote",
  formsBrand: "Studio Larch",
  formsH1: "Request a quote",
  formsLead: "Tell us about the project and we will reply within two working days.",
  formsName: "Your name",
  formsEmail: "Email",
  formsMsg: "About the project",
  formsSend: "Send request",
  bankTitle: "Northfield Bank - Accounts",
  bankBrand: "Northfield Bank",
  bankH1: "Everyday account",
  bankBalance: "Available balance",
  bankAmount: "$2,418.60",
  bankRecent: "Recent activity",
  bankRow1: "Grocery market",
  bankRow2: "Salary",
  bankRow3: "Rent",
  bankTransfer: "Transfer money",
};

const ZH: Copy = {
  lang: "zh-Hant-TW",
  shopTitle: "松港選物 - 手沖陶瓷濾杯組",
  shopBrand: "松港選物",
  shopNav: "廚房 · 茶與咖啡 · 禮物",
  shopProduct: "手沖陶瓷濾杯組",
  shopBlurb: "手工上釉的濾杯、分享壺與兩只杯子，可放洗碗機。",
  shopPrice: "NT$1,480",
  shopQty: "數量",
  shopShip: "3 到 5 天免運費送達",
  shopTotal: "合計",
  shopOrder: "送出訂單",
  shopDone: "訂單已送出，確認編號 A-1042。",
  docsTitle: "Parcel API - 速率限制",
  docsBrand: "Parcel 文件",
  docsNav: "指南 · API 參考 · 更新紀錄",
  docsSearch: "搜尋文件",
  docsH1: "速率限制",
  docsP1: "每把 API 金鑰每分鐘最多 600 次請求。超過上限時，API 會回覆狀態碼 429，並附上 Retry-After 標頭。",
  docsP2: "請等標頭給的秒數之後再重試。批次端點每呼叫一次算一次請求，不是每個項目算一次。",
  docsCode: "curl https://api.parcel.example/v2/shipments -H 'Authorization: Bearer $KEY'",
  formsTitle: "落葉松設計 - 索取報價",
  formsBrand: "落葉松設計",
  formsH1: "索取報價",
  formsLead: "說明一下你的專案，我們會在兩個工作天內回覆。",
  formsName: "你的名字",
  formsEmail: "電子郵件",
  formsMsg: "專案簡介",
  formsSend: "送出需求",
  bankTitle: "北原銀行 - 帳戶",
  bankBrand: "北原銀行",
  bankH1: "日常帳戶",
  bankBalance: "可用餘額",
  bankAmount: "NT$72,418",
  bankRecent: "近期交易",
  bankRow1: "超市購物",
  bankRow2: "薪資入帳",
  bankRow3: "房租",
  bankTransfer: "轉帳",
};

const BASE_CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.55 "Segoe UI",system-ui,-apple-system,"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#1f2933;background:#f6f7f9}
header{display:flex;align-items:center;justify-content:space-between;padding:16px 32px;background:#fff;border-bottom:1px solid #e3e7ec}
header b{font-size:19px;letter-spacing:.2px}
header span{display:none}
main{max-width:760px;margin:0 auto;padding:36px 28px}
button{font:inherit;font-weight:600;border:0;border-radius:10px;padding:12px 22px;cursor:pointer}
`;

const page = (copy: Copy, title: string, accent: string, body: string, extraCss = "", script = ""): string => `<!doctype html>
<html lang="${copy.lang}"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${BASE_CSS}button.primary{background:${accent};color:#fff}header b{color:${accent}}${extraCss}</style></head>
<body>${body}${script === "" ? "" : `<script>${script}</script>`}</body></html>`;

function shop(copy: Copy): string {
  return page(
    copy,
    copy.shopTitle ?? "",
    "#9c4a2f",
    `<header><b>${copy.shopBrand}</b><span>${copy.shopNav}</span></header>
<main><div class="card"><div class="art" aria-hidden="true"><i></i><u></u></div>
<div class="info"><h1>${copy.shopProduct}</h1><p>${copy.shopBlurb}</p><p class="price">${copy.shopPrice}</p>
<p class="meta"><label>${copy.shopQty} <select aria-label="${copy.shopQty}"><option>1</option><option>2</option></select></label></p>
<p class="meta">${copy.shopShip}</p><p class="total">${copy.shopTotal} <b>${copy.shopPrice}</b></p>
<button type="button" id="order" class="primary">${copy.shopOrder}</button>
<p id="status" class="ok" role="status"></p></div></div></main>`,
    `.card{display:flex;gap:32px;background:#fff;border:1px solid #e3e7ec;border-radius:16px;padding:28px}
.art{flex:0 0 220px;height:260px;border-radius:12px;background:linear-gradient(160deg,#ead9c9,#d3b79c);position:relative}
.art i{position:absolute;left:50px;top:70px;width:120px;height:110px;border-radius:0 0 60px 60px;background:#fbf4ec;box-shadow:inset 0 -10px 0 #cf9d78}
.art u{position:absolute;left:92px;top:40px;width:36px;height:34px;border-radius:50% 50% 0 0;background:#fbf4ec}
h1{margin:0 0 6px;font-size:26px}.price{font-size:24px;font-weight:700;margin:12px 0}
.meta{color:#52606d;margin:6px 0}.total{font-size:18px;margin:18px 0}.ok{color:#1b7f4d;font-weight:600;min-height:1.6em}
select{font:inherit;padding:4px 8px;margin-left:6px}`,
    `document.getElementById('order').addEventListener('click',function(){this.disabled=true;this.textContent='✓';this.style.opacity='.55';document.getElementById('status').textContent=${JSON.stringify(copy.shopDone)}})`,
  );
}

function docs(copy: Copy): string {
  return page(
    copy,
    copy.docsTitle ?? "",
    "#2d5fb4",
    `<header><b>${copy.docsBrand}</b><span>${copy.docsNav}</span></header>
<main><input id="q" type="search" aria-label="${copy.docsSearch}" placeholder="${copy.docsSearch}">
<h1>${copy.docsH1}</h1><p>${copy.docsP1}</p><p>${copy.docsP2}</p><pre>${copy.docsCode}</pre></main>`,
    `input{width:100%;font:inherit;padding:11px 14px;border:1px solid #cbd2d9;border-radius:10px;margin-bottom:22px;background:#fff}
h1{font-size:30px;margin:8px 0 14px}pre{background:#1f2933;color:#e4e7eb;padding:16px;border-radius:10px;overflow:auto;font-size:14px}`,
  );
}

function forms(copy: Copy): string {
  return page(
    copy,
    copy.formsTitle ?? "",
    "#2f7d6d",
    `<header><b>${copy.formsBrand}</b><span>&nbsp;</span></header>
<main><h1>${copy.formsH1}</h1><p>${copy.formsLead}</p>
<form onsubmit="return false"><label>${copy.formsName}<input type="text" name="name"></label>
<label>${copy.formsEmail}<input type="email" name="email"></label>
<label>${copy.formsMsg}<textarea name="message" rows="4"></textarea></label>
<button type="submit" class="primary">${copy.formsSend}</button></form></main>`,
    `h1{font-size:30px;margin:0 0 8px}label{display:block;margin:16px 0;font-weight:600;color:#3e4c59}
input,textarea{display:block;width:100%;font:inherit;font-weight:400;padding:10px 12px;margin-top:6px;border:1px solid #cbd2d9;border-radius:10px;background:#fff}`,
  );
}

function bank(copy: Copy): string {
  return page(
    copy,
    copy.bankTitle ?? "",
    "#243b6b",
    `<header><b>${copy.bankBrand}</b><span>&nbsp;</span></header>
<main><h1>${copy.bankH1}</h1><div class="bal"><span>${copy.bankBalance}</span><b>${copy.bankAmount}</b></div>
<button type="button" class="primary">${copy.bankTransfer}</button>
<h2>${copy.bankRecent}</h2><ul><li>${copy.bankRow1}<i>-</i></li><li>${copy.bankRow2}<i>+</i></li><li>${copy.bankRow3}<i>-</i></li></ul></main>`,
    `h1{font-size:28px;margin:0 0 18px}.bal{background:#fff;border:1px solid #e3e7ec;border-radius:14px;padding:22px 26px;margin-bottom:20px}
.bal span{display:block;color:#52606d}.bal b{font-size:34px}h2{font-size:18px;margin:30px 0 8px}
ul{list-style:none;margin:0;padding:0;background:#fff;border:1px solid #e3e7ec;border-radius:12px}li{padding:13px 18px;border-bottom:1px solid #eef1f4;display:flex;justify-content:space-between}li:last-child{border:0}i{font-style:normal;color:#7b8794}`,
  );
}

function render(site: ReadmeSite, acceptLanguage: string): string {
  const copy = /^zh/iu.test(acceptLanguage.trim()) ? ZH : EN;
  switch (site) {
    case "shop.example":
      return shop(copy);
    case "docs.example":
      return docs(copy);
    case "forms.example":
      return forms(copy);
    case "bank.example":
      return bank(copy);
  }
}

function handle(request: IncomingMessage, response: ServerResponse): void {
  const host = (request.headers.host ?? "").split(":")[0]?.toLowerCase() ?? "";
  const site = README_SITES.find((candidate) => candidate === host);
  const path = (request.url ?? "/").split("?")[0];
  if (site === undefined || path === "/favicon.ico") {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    response.end("not-found");
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(render(site, String(request.headers["accept-language"] ?? "en")));
}

/** Starts the one server behind all four names. Resolves once it listens. */
export async function startReadmeSites(port = README_SITES_PORT): Promise<{ close(): Promise<void> }> {
  const server: Server = createServer({ pfx: readFileSync(leafPath()), passphrase: PFX_PASSPHRASE }, handle);
  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => done());
  });
  return {
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
