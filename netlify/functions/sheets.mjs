const workbook = "https://docs.google.com/spreadsheets/d/e/2PACX-1vTLUoIBZN81To_awB8uKZT2fya6Fcy_9fRqDMW-E2Ix1Q5NyvCbqW_WzSfodWneNj3-fbmg2TwCRT2F";

async function google(path) {
  const response = await fetch(workbook + path, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`Google Sheets responded with HTTP ${response.status}.`);
  return response;
}

function listTabs(html) {
  const tabs = [];
  const items = /items\.push\(\{\s*name:\s*"(GP|GW)\s*(\d+)"\s*,[^}]*?\bgid:\s*"(-?\d+)"/gi;
  for (const [, type, number, gid] of html.matchAll(items)) {
    tabs.push({ type: type.toUpperCase(), number: Number(number), gid });
  }
  if (!tabs.length) throw new Error("The published workbook did not list GP or GW tabs.");
  return tabs;
}

export async function dataResponse(request) {
  const tab = new URL(request.url).searchParams.get("gid");
  if (tab !== null && !/^-?\d{1,12}$/.test(tab)) {
    return Response.json({ error: "Invalid worksheet tab." }, { status: 400 });
  }
  try {
    if (tab === null) {
      const response = await google("/pubhtml");
      return Response.json(listTabs(await response.text()), {
        headers: { "Cache-Control": "no-store" }
      });
    }
    const response = await google(`/pub?output=csv&gid=${tab}&single=true`);
    if (response.headers.get("content-type")?.includes("text/html")) {
      throw new Error("Google Sheets did not return a CSV for this tab.");
    }
    return new Response(response.body, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" }
    });
  } catch (error) {
    return Response.json({ error: error.message || "Could not read the published spreadsheet." }, { status: 502 });
  }
}

export default dataResponse;
