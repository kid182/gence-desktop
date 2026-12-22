import { BrowserWindow, clipboard, ipcMain, shell, type WebContents } from "electron";
import { execFile } from "child_process";
import * as path from "path";
import { APP_URL } from "./config";

/**
 * Cong cu > Lay ma Wi-Fi cham cong (tu 1.1.5, #bssid-wifi). Doc ma diem phat (BSSID) cua moi Wi-Fi may bat duoc bang
 * `netsh` de quan tri khai danh muc Wi-Fi cham cong (app Gence so BSSID luc cham). Giong cong cu tra BSSID cua AMIS.
 *
 * Them vao danh muc KHONG goi may chu tu day: app khong giu token. Main nho tab ERP dang chon goi (preload.ts
 * `datXuLyErp`, erpgence components/layout/desktop-cau-noi.tsx) - dung phien dang nhap + token cua web.
 */

export interface DiemPhat {
  ten: string;
  bssid: string;
  bang: string | null; // "2,4 GHz" | "5 GHz" | "6 GHz"
  kenh: number | null;
  tin_hieu: number | null; // %
  dang_noi: boolean;
}

export type KetQuaQuet =
  | { ok: true; ds: DiemPhat[]; dang_noi: { ten: string; bssid: string }[] }
  | { ok: false; ma: "vi_tri" | "khong_wifi" | "chua_ho_tro" | "loi"; chu: string };

const MAU_MA = /([0-9a-f]{2}[:-]){5}[0-9a-f]{2}/i;
const chuanMa = (m: string) => m.toLowerCase().replace(/-/g, ":");

/** Kenh -> bang tan khi netsh ban cu khong in dong "Band". Kenh 6 GHz trung so voi 2,4 / 5 nen khong doan. */
const bangTheoKenh = (k: number | null) => (k == null ? null : k <= 14 ? "2,4 GHz" : k <= 177 ? "5 GHz" : null);

function chuanBang(v: string): string | null {
  const m = v.match(/(2[.,]4|5|6)\s*GHz/i);
  return m ? `${m[1].replace(".", ",")} GHz` : null;
}

/**
 * Tach `netsh wlan show networks mode=bssid`. Nhan theo DANG gia tri, khong theo chu cua nhan (Windows tieng Viet
 * dich nhan): "SSID n :" -> ten, "BSSID n :" + ma -> diem phat; trong khoi diem phat: "...%" -> cuong do, "... GHz" ->
 * bang tan, nhan co "Channel" / "Kenh" -> kenh.
 */
export function tachMang(chu: string): DiemPhat[] {
  const ra: DiemPhat[] = [];
  let ten = "";
  let cur: DiemPhat | null = null;
  for (const dong of chu.split(/\r?\n/)) {
    const i = dong.indexOf(":");
    if (i === -1) continue;
    const nhan = dong.slice(0, i).trim();
    const gt = dong.slice(i + 1).trim();
    if (/^BSSID\b/i.test(nhan)) {
      const ma = gt.match(MAU_MA);
      if (!ma) continue;
      const bssid = chuanMa(ma[0]);
      cur = ra.find((x) => x.bssid === bssid) ?? null;
      if (!cur) ra.push((cur = { ten, bssid, bang: null, kenh: null, tin_hieu: null, dang_noi: false }));
      continue;
    }
    if (/^SSID\b/i.test(nhan)) {
      ten = gt;
      cur = null;
      continue;
    }
    if (!cur) continue;
    if (/^\d{1,3}\s*%$/.test(gt)) cur.tin_hieu = Number(gt.replace(/\D/g, ""));
    else if (/GHz/i.test(gt) && /band|băng|bang/i.test(nhan)) cur.bang = chuanBang(gt);
    else if (/channel|kênh|kenh/i.test(nhan) && /^\d{1,3}$/.test(gt)) cur.kenh = Number(gt);
  }
  for (const d of ra) d.bang ??= bangTheoKenh(d.kenh);
  return ra;
}

/** Tach `netsh wlan show interfaces`: cap SSID + "AP BSSID" cua tung card dang noi. */
export function tachDangNoi(chu: string): { ten: string; bssid: string; bang: string | null; kenh: number | null; tin_hieu: number | null }[] {
  const ra: { ten: string; bssid: string; bang: string | null; kenh: number | null; tin_hieu: number | null }[] = [];
  let ten = "";
  let cur: (typeof ra)[number] | null = null;
  for (const dong of chu.split(/\r?\n/)) {
    const i = dong.indexOf(":");
    if (i === -1) continue;
    const nhan = dong.slice(0, i).trim();
    const gt = dong.slice(i + 1).trim();
    if (/^(Name|Tên)$/i.test(nhan)) {
      ten = "";
      cur = null;
    } else if (/^SSID$/i.test(nhan)) ten = gt;
    else if (/BSSID/i.test(nhan)) {
      const ma = gt.match(MAU_MA);
      if (ma) ra.push((cur = { ten, bssid: chuanMa(ma[0]), bang: null, kenh: null, tin_hieu: null }));
    } else if (cur) {
      if (/^\d{1,3}\s*%$/.test(gt)) cur.tin_hieu = Number(gt.replace(/\D/g, ""));
      else if (/GHz/i.test(gt) && /band|băng|bang/i.test(nhan)) cur.bang = chuanBang(gt);
      else if (/channel|kênh|kenh/i.test(nhan) && /^\d{1,3}$/.test(gt)) cur.kenh = Number(gt);
    }
  }
  return ra;
}

/** Chay netsh voi trang ma UTF-8 (ten Wi-Fi co dau). Tra ca stdout lan loi vi netsh bao loi qua stdout. */
function netsh(lenh: string): Promise<{ ma: number; chu: string }> {
  return new Promise((ok) => {
    execFile(
      "cmd.exe",
      ["/d", "/s", "/c", `chcp 65001 >nul & netsh wlan ${lenh}`],
      { windowsHide: true, timeout: 20000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => ok({ ma: err ? (typeof err.code === "number" ? err.code : 1) : 0, chu: `${stdout ?? ""}\n${stderr ?? ""}` }),
    );
  });
}

/** Loi cua netsh -> ma + cau ngan. Win 11 24H2 tro di: chua bat Dich vu dinh vi thi netsh tu choi doc Wi-Fi. */
function phanLoaiLoi(chu: string): KetQuaQuet | null {
  if (/location|vị trí|dinh vi|định vị/i.test(chu) && /permission|quyền|privacy|quyen/i.test(chu)) {
    return { ok: false, ma: "vi_tri", chu: "Windows đang chặn đọc Wi-Fi vì Dịch vụ định vị (Location) đang tắt." };
  }
  if (/wlansvc|no wireless interface|không có giao diện không dây|AutoConfig/i.test(chu)) {
    return { ok: false, ma: "khong_wifi", chu: "Máy này không có Wi-Fi hoặc Wi-Fi đang tắt." };
  }
  return null;
}

export async function quetWifi(): Promise<KetQuaQuet> {
  // Thu khong can Wi-Fi: GENCE_WIFI_MAU=<thu muc co networks.txt + interfaces.txt> (ket qua netsh chep tu may khac).
  const mau = process.env.GENCE_WIFI_MAU;
  if (mau) {
    const fs = await import("fs");
    const doc = (t: string) => ({ ma: 0, chu: fs.readFileSync(path.join(mau, t), "utf8") });
    return ghep(doc("interfaces.txt"), doc("networks.txt"));
  }
  if (process.platform !== "win32") {
    return { ok: false, ma: "chua_ho_tro", chu: "Bản macOS chưa lấy được mã. Dùng máy Windows, hoặc làm theo hướng dẫn macOS trên ERP." };
  }
  const [giao, mang] = await Promise.all([netsh("show interfaces"), netsh("show networks mode=bssid")]);
  return ghep(giao, mang);
}

function ghep(giao: { chu: string }, mang: { chu: string }): KetQuaQuet {
  const loi = phanLoaiLoi(mang.chu) ?? phanLoaiLoi(giao.chu);
  const ds = tachMang(mang.chu);
  const noi = tachDangNoi(giao.chu);
  if (!ds.length && !noi.length) {
    return loi ?? { ok: false, ma: "loi", chu: (mang.chu.trim().split(/\r?\n/).find((l) => l.trim()) ?? "netsh không trả kết quả").slice(0, 200) };
  }
  // Wi-Fi dang noi: danh dau, them neu ban quet chua co (netsh networks doi khi chua liet ke mang dang noi).
  for (const n of noi) {
    const d = ds.find((x) => x.bssid === n.bssid);
    if (d) {
      d.dang_noi = true;
      d.ten ||= n.ten;
    } else ds.push({ ten: n.ten, bssid: n.bssid, bang: n.bang ?? bangTheoKenh(n.kenh), kenh: n.kenh, tin_hieu: n.tin_hieu, dang_noi: true });
  }
  // Wi-Fi dang noi dung dau (ca cac ma cung ten), roi theo ten, roi cuong do.
  const tenNoi = new Set(noi.map((n) => n.ten).filter(Boolean));
  const hang = (d: DiemPhat) => (d.dang_noi ? 0 : tenNoi.has(d.ten) ? 1 : 2);
  ds.sort((a, b) => hang(a) - hang(b) || a.ten.localeCompare(b.ten, "vi") || (b.tin_hieu ?? 0) - (a.tin_hieu ?? 0));
  return { ok: true, ds, dang_noi: noi.map(({ ten, bssid }) => ({ ten, bssid })) };
}

/* ----------------------------- Nho tab ERP goi may chu ----------------------------- */
type TraErp = { id: number; ok: boolean; data?: unknown; ma?: string; loi?: string };
const cho = new Map<number, { wc: WebContents; xong: (r: TraErp) => void }>();
let soHoi = 0;

ipcMain.on("gence:tra-erp", (e, r: TraErp) => {
  const c = cho.get(r?.id);
  if (!c || c.wc !== e.sender) return; // chi nhan tra loi tu dung tab da hoi
  cho.delete(r.id);
  c.xong(r);
});

/** Gui yeu cau sang tab ERP, cho tra loi. Tab chua dang ky xu ly (chua dang nhap / ERP ban cu) -> ma erp_chua_ho_tro. */
function hoiErp(wc: WebContents | null | undefined, loai: string, duLieu?: unknown, ms = 60000): Promise<TraErp> {
  if (!wc || wc.isDestroyed()) return Promise.resolve({ id: 0, ok: false, ma: "khong_tab" });
  let host = "";
  try {
    host = new URL(wc.getURL()).host;
  } catch {
    /* trang trong */
  }
  if (host !== new URL(APP_URL).host) return Promise.resolve({ id: 0, ok: false, ma: "khong_tab" });
  const id = ++soHoi;
  return new Promise((xong) => {
    const hen = setTimeout(() => {
      cho.delete(id);
      xong({ id, ok: false, ma: "het_gio" });
    }, ms);
    cho.set(id, { wc, xong: (r) => (clearTimeout(hen), xong(r)) });
    wc.send("gence:hoi-erp", { id, loai, du_lieu: duLieu });
  });
}

/* ----------------------------- Cua so cong cu ----------------------------- */
let cuaSo: BrowserWindow | null = null;

export function moCongCuWifi(cha: BrowserWindow | null, tabErp: () => WebContents | null | undefined): void {
  if (cuaSo && !cuaSo.isDestroyed()) {
    if (cuaSo.isMinimized()) cuaSo.restore();
    cuaSo.focus();
    return;
  }
  cuaSo = new BrowserWindow({
    width: 860,
    height: 600,
    minWidth: 640,
    minHeight: 420,
    parent: cha ?? undefined,
    title: "Lấy mã Wi-Fi chấm công",
    backgroundColor: "#ffffff",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "wifi-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  cuaSo.setMenu(null);
  cuaSo.loadFile(path.join(__dirname, "..", "ui", "wifi.html"));
  cuaSo.webContents.on("will-navigate", (e) => e.preventDefault());
  cuaSo.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  cuaSo.once("ready-to-show", () => cuaSo?.show());
  const wc = cuaSo.webContents;
  cuaSo.on("closed", () => {
    cuaSo = null;
  });
  laTabErp = tabErp;
  cuaSoWc = wc;
}

let laTabErp: () => WebContents | null | undefined = () => null;
let cuaSoWc: WebContents | null = null;
const tuCuaSo = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!cuaSoWc && e.sender === cuaSoWc;

/** Goi mot lan khi app san sang. */
export function initWifi(): void {
  ipcMain.handle("wifi:quet", async (e) => (tuCuaSo(e) ? quetWifi() : { ok: false, ma: "loi", chu: "Không được gọi." }));
  ipcMain.handle("wifi:danh-muc", async (e) => (tuCuaSo(e) ? hoiErp(laTabErp(), "wifi-ds", undefined, 20000) : null));
  ipcMain.handle("wifi:them", async (e, ds: { bssid: string; ten?: string }[]) => {
    if (!tuCuaSo(e) || !Array.isArray(ds)) return null;
    const sach = ds
      .filter((x) => x && typeof x.bssid === "string" && MAU_MA.test(x.bssid))
      .slice(0, 50)
      .map((x) => ({ bssid: chuanMa(x.bssid), ten: typeof x.ten === "string" ? x.ten.slice(0, 120) : undefined }));
    return hoiErp(laTabErp(), "wifi-them", sach);
  });
  ipcMain.on("wifi:chep", (e, chu: string) => {
    if (tuCuaSo(e) && typeof chu === "string") clipboard.writeText(chu.slice(0, 20000));
  });
  ipcMain.on("wifi:mo-vi-tri", (e) => {
    if (tuCuaSo(e) && process.platform === "win32") void shell.openExternal("ms-settings:privacy-location");
  });
}
