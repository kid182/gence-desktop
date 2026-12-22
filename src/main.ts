import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  ipcMain,
  shell,
  nativeImage,
  safeStorage,
} from "electron";
import * as path from "path";
import * as fs from "fs";
import {
  APP_URL,
  ALLOWED_HOSTS,
  APP_NAME,
  APP_ID,
  WINDOW_TITLE,
  WINDOW_DEFAULT,
  WINDOW_MIN,
  TITLEBAR_HEIGHT,
} from "./config";
import {
  TITLEBAR_FILE,
  TOOLBAR_PRELOAD,
  initToolbar,
  attachToolbar,
  detachToolbar,
  wireTab,
  onTabsChanged,
  layoutPanel,
  refreshToolbar,
} from "./toolbar";
import {
  setupAutoUpdate,
  watchWindow,
  checkNow,
  installUpdate,
  pendingVersion,
  updateState,
  consumeRelaunchHidden,
} from "./updater";
import { chungThu, kyPdf, type TuyChonKy } from "./kyso";
import { initWifi } from "./wifi";
import { initTabs, layoutTabs, activeTab, allTabs, newTab, saveTabsBeforeQuit, disposeTabs, layHatGiong } from "./tabs";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

// Khoi dong cung Windows, hoac vua tu cap nhat luc dang an -> chay an vao tray (khong bung cua so).
const startHidden = process.argv.includes("--hidden") || consumeRelaunchHidden();

/* ----------------------------- Luu kich thuoc cua so ----------------------------- */
type Bounds = { width: number; height: number; x?: number; y?: number };
const boundsFile = () => path.join(app.getPath("userData"), "window-bounds.json");

function loadBounds(): Bounds {
  try {
    const raw = fs.readFileSync(boundsFile(), "utf-8");
    const b = JSON.parse(raw);
    if (b && typeof b.width === "number" && typeof b.height === "number") return b;
  } catch {
    /* dung mac dinh */
  }
  return { ...WINDOW_DEFAULT };
}

function saveBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    fs.writeFileSync(boundsFile(), JSON.stringify(mainWindow.getBounds()));
  } catch {
    /* ignore */
  }
}

/* ----------------------------- Cua so chinh ----------------------------- */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
const isAllowed = (url: string) => ALLOWED_HOSTS.includes(hostOf(url));

// Dinh vi lai webview erpgence ben duoi title bar khi cua so doi kich thuoc.
function layoutView(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { width, height } = mainWindow.getContentBounds();
  layoutTabs({
    x: 0,
    y: TITLEBAR_HEIGHT,
    width,
    height: Math.max(0, height - TITLEBAR_HEIGHT),
  });
  layoutPanel();
}

function createWindow(): void {
  const b = loadBounds();
  mainWindow = new BrowserWindow({
    width: b.width,
    height: b.height,
    x: b.x,
    y: b.y,
    minWidth: WINDOW_MIN.width,
    minHeight: WINDOW_MIN.height,
    title: WINDOW_TITLE,
    show: !startHidden, // khoi dong cung may -> khong bung cua so, chi nam o tray
    backgroundColor: "#183756",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    // Title bar tuy chinh chay dai: bo title bar OS + menu; nut min/max/close la overlay ben phai.
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#183756", // khop mau title bar HTML
      symbolColor: "#ffffff", // nut trang tren nen #183756
      height: TITLEBAR_HEIGHT,
    },
    webPreferences: {
      preload: TOOLBAR_PRELOAD, // cau noi rieng cua thanh tren cung (khong phai cua erpgence)
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // BrowserWindow = thanh tren cung (ui/titlebar.html): ten app + nut dieu huong + tien ich,
  // ben phai la nut min/max/close (titleBarOverlay). erpgence load trong WebContentsView ben duoi
  // -> nhu tab trinh duyet, khong bao gio de len noi dung.
  mainWindow.loadFile(TITLEBAR_FILE);
  mainWindow.on("page-title-updated", (e) => e.preventDefault());

  // erpgence chay trong cac tab (src/tabs.ts) - moi tab mot WebContentsView ben duoi title bar.
  attachToolbar(mainWindow);
  initTabs(mainWindow, {
    preload: path.join(__dirname, "preload.js"),
    onSetup: (wc) => {
      wireTab(wc);
      // Link cung host mo cua so moi (target=_blank, window.open) -> mo thanh TAB moi ngay ben phai; host la -> trinh duyet.
      wc.setWindowOpenHandler(({ url }) => {
        if (isAllowed(url) && hostOf(url) === hostOf(APP_URL)) newTab(url);
        else if (/^https?:/i.test(url)) shell.openExternal(url);
        return { action: "deny" };
      });
      wc.on("will-navigate", (e, url) => {
        if (!isAllowed(url)) {
          e.preventDefault();
          shell.openExternal(url);
        }
      });
    },
    onChange: onTabsChanged,
  });
  watchWindow(mainWindow);
  layoutView();

  // Resize/maximize -> dinh vi lai webview + luu kich thuoc (debounce).
  let saveTimer: NodeJS.Timeout | null = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBounds, 400);
  };
  mainWindow.on("resize", () => {
    layoutView();
    scheduleSave();
  });
  mainWindow.on("maximize", layoutView);
  mainWindow.on("unmaximize", layoutView);
  mainWindow.on("move", scheduleSave);
  // Windows tat may / dang xuat: co the khong qua before-quit -> ghi danh sach tab truoc.
  mainWindow.on("session-end", () => {
    saveBounds();
    saveTabsBeforeQuit();
  });

  // Dong cua so = thu nho xuong tray (khong thoat) tru khi thuc su quit.
  mainWindow.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow?.hide();
    } else {
      saveBounds();
      saveTabsBeforeQuit();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
    disposeTabs();
    detachToolbar();
  });
}

/* ----------------------------- Khoi dong cung may ----------------------------- */
function isAutoStart(): boolean {
  return app.getLoginItemSettings().openAtLogin;
}

function setAutoStart(enabled: boolean): void {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    openAsHidden: true, // macOS: mo an
    args: ["--hidden"], // Windows: bao main chay vao tray, khong bung cua so
  });
}

// Lan cai/chay dau tien -> bat auto-start mac dinh. Sau do ton trong lua chon cua user (tray toggle).
function ensureDefaultAutoStart(): void {
  // Chay thu bang electron (npm run dev / user-data-dir rieng) khong duoc dang ky electron.exe vao khoi dong cung Windows.
  if (!app.isPackaged) return;
  const marker = path.join(app.getPath("userData"), ".autostart-set");
  try {
    if (fs.existsSync(marker)) return;
    setAutoStart(true);
    fs.writeFileSync(marker, "1");
  } catch {
    /* ignore */
  }
}

/* ----------------------------- Tray ----------------------------- */
function createTray(): void {
  const buildDir = path.join(__dirname, "..", "build");
  let image: ReturnType<typeof nativeImage.createFromPath>;
  if (process.platform === "darwin") {
    // macOS: template (den + alpha) -> OS tu recolor theo theme. @2x tu bat cung thu muc.
    image = nativeImage.createFromPath(path.join(buildDir, "trayTemplate.png"));
    image.setTemplateImage(true);
  } else {
    // Windows: ban trang. 16px chuan, 32px cho man hinh HiDPI.
    image = nativeImage.createFromPath(path.join(buildDir, "tray-white-16.png"));
  }
  // Fallback neu thieu file: dung tray.png roi cuoi cung icon.png resize.
  if (image.isEmpty()) {
    image = nativeImage.createFromPath(path.join(buildDir, "tray.png"));
    if (image.isEmpty()) {
      image = nativeImage
        .createFromPath(path.join(buildDir, "icon.png"))
        .resize({ width: 16, height: 16 });
    }
  }
  tray = new Tray(image);
  tray.setToolTip(APP_NAME);
  refreshTrayMenu();
  tray.on("click", () => showWindow());
}

// Dung lai menu khay moi khi trang thai doi (vd vua tai xong ban cap nhat).
function refreshTrayMenu(): void {
  if (!tray) return;
  const ready = pendingVersion();
  const updateItems: Electron.MenuItemConstructorOptions[] = ready
    ? [{ label: `Cập nhật lên ${ready} và khởi động lại`, click: () => installUpdate(true) }]
    : [];
  const menu = Menu.buildFromTemplate([
    { label: `Phiên bản ${app.getVersion()}`, enabled: false },
    ...updateItems,
    { type: "separator" },
    { label: "Mở " + APP_NAME, click: () => showWindow() },
    { type: "separator" },
    {
      label: "Mở công cụ nhà phát triển (DevTools)",
      click: () => {
        if (!mainWindow) createWindow();
        showWindow();
        activeTab()?.webContents.openDevTools({ mode: "detach" });
      },
    },
    {
      label: "Test thông báo",
      click: () => {
        if (!Notification.isSupported()) {
          console.warn("[notify-test] Notification khong duoc OS ho tro");
          return;
        }
        try {
          const n = new Notification({
            title: APP_NAME,
            body: "Đây là thông báo test. Nếu bạn thấy dòng này, native notification hoạt động.",
            silent: false,
            icon: path.join(__dirname, "..", "build", "icon.png"),
          });
          n.on("click", () => showWindow());
          n.show();
        } catch (err) {
          console.error("[notify-test] loi:", err);
        }
      },
    },
    {
      label: "Kiểm tra cập nhật",
      click: () => void checkNow(true),
    },
    {
      label: "Khởi động cùng Windows",
      type: "checkbox",
      checked: isAutoStart(),
      click: (item) => setAutoStart(item.checked),
    },
    { type: "separator" },
    {
      label: "Thoát",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function showWindow(): void {
  if (!mainWindow) createWindow();
  else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

/* ----------------------------- IPC (cau noi web) ----------------------------- */
// Tab nhan ban xin sessionStorage cua tab goc (preload.ts, dong bo, mot lan). Chi trang ERP.
ipcMain.on("gence:tab-seed", (e) => {
  e.returnValue = hostOf(e.senderFrame?.url ?? "") === hostOf(APP_URL) ? layHatGiong(e.sender.id) : null;
});

ipcMain.on("gence:version", (e) => {
  e.returnValue = app.getVersion();
});

// Dedup: cùng 1 notification id (nhieu hook web cung goi notify) -> chi hien 1 lan.
const recentNotifyIds = new Map<string, number>();
const NOTIFY_DEDUP_MS = 10_000;

ipcMain.on(
  "gence:notify",
  (_e, payload: { id?: string | number; title: string; body?: string; url?: string }) => {
    if (!payload?.title) return;
    if (!Notification.isSupported()) {
      console.warn("[notify] Notification khong duoc OS ho tro");
      return;
    }

    // Bo qua neu vua hien notification cung id trong 10s (chong double tu 2 hook, va tu NHIEU TAB cung chay erpgence -
    // tu 1.1.1 moi tab deu nghe Reverb). Tin khong co id thi khoa theo tieu de + noi dung.
    {
      const key = payload.id != null ? String(payload.id) : "t:" + payload.title + "|" + (payload.body || "");
      const now = Date.now();
      const last = recentNotifyIds.get(key);
      if (last && now - last < NOTIFY_DEDUP_MS) return;
      recentNotifyIds.set(key, now);
      // Don rac cac id cu de Map khong phinh vo han.
      for (const [k, t] of recentNotifyIds) {
        if (now - t > NOTIFY_DEDUP_MS) recentNotifyIds.delete(k);
      }
    }
    try {
      const n = new Notification({
        title: payload.title,
        body: payload.body || "",
        silent: false,
        // Windows can icon de render toast; dung logo app (da bundle trong files).
        icon: path.join(__dirname, "..", "build", "icon.png"),
      });
      n.on("click", () => {
        showWindow();
        if (payload.url) activeTab()?.webContents.send("gence:open", payload.url);
      });
      n.show();
    } catch (err) {
      console.error("[notify] hien notification that bai:", err);
    }
  },
);

/* ----------------------------- Luu mat khau (safeStorage) ----------------------------- */
// Ma hoa theo may bang DPAPI (Windows) / Keychain (macOS). File chi giai duoc tren dung may + user do.
const credFile = () => path.join(app.getPath("userData"), "credentials.bin");

ipcMain.handle(
  "gence:cred-save",
  (_e, cred: { username: string; password: string }): boolean => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (!cred?.username || !cred?.password) return false;
      const enc = safeStorage.encryptString(JSON.stringify(cred));
      fs.writeFileSync(credFile(), enc);
      return true;
    } catch {
      return false;
    }
  },
);

ipcMain.handle("gence:cred-load", (): { username: string; password: string } | null => {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const p = credFile();
    if (!fs.existsSync(p)) return null;
    const cred = JSON.parse(safeStorage.decryptString(fs.readFileSync(p)));
    if (cred?.username && cred?.password) return cred;
    return null;
  } catch {
    return null; // file hong / doi may -> coi nhu chua luu
  }
});

ipcMain.handle("gence:cred-clear", (): boolean => {
  try {
    const p = credFile();
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return true;
  } catch {
    return false;
  }
});

// ERP hoi / ra lenh cap nhat (components/layout/desktop-update-gate.tsx ben erpgence).
ipcMain.handle("gence:update-state", () => updateState());
ipcMain.handle("gence:update-check", async () => {
  await checkNow();
  return updateState();
});
ipcMain.on("gence:update-install", () => installUpdate(true));

/* ----------------------------- Ky so PDF bang USB token (kyso.ts) ----------------------------- */
// Chi trang ERP (quanly.gence.vn) duoc goi: ky bang token phap nhan la viec nhay cam, cua so dieu huong lac sang trang khac
// (dang nhap Google...) khong duoc cham toi. Tra { ok, data | loi } de preload nem lai Error co cau tieng Viet sach.
const laTrangErp = (e: Electron.IpcMainInvokeEvent) => hostOf(e.senderFrame?.url ?? "") === new URL(APP_URL).host;

ipcMain.handle("gence:kyso-chung-thu", async (e) => {
  if (!laTrangErp(e)) return { ok: false, loi: "Chỉ trang ERP Gence được dùng ký số." };
  try {
    return { ok: true, data: await chungThu() };
  } catch (err) {
    return { ok: false, loi: "Không đọc được chứng thư số: " + (err instanceof Error ? err.message : String(err)) };
  }
});

ipcMain.handle("gence:kyso-ky-pdf", async (e, pdf: Uint8Array, tuyChon: TuyChonKy) => {
  if (!laTrangErp(e)) return { ok: false, loi: "Chỉ trang ERP Gence được dùng ký số." };
  try {
    return { ok: true, data: await kyPdf(pdf, tuyChon) };
  } catch (err) {
    return { ok: false, loi: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.on("gence:badge", (_e, count: number) => {
  const c = Math.max(0, Number(count) || 0);
  app.setBadgeCount(c); // macOS dock / Linux; Windows overlay se bo sung sau
  if (process.platform === "win32" && mainWindow && !mainWindow.isFocused() && c > 0) {
    mainWindow.flashFrame(true);
  }
});

/* ----------------------------- Lifecycle ----------------------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());

  app.whenReady().then(() => {
    // Bat buoc: Windows lay display name cua notification + gom taskbar tu ID nay.
    // Khong set -> hien "Electron".
    app.setAppUserModelId(APP_ID);
    // Bo menu mac dinh (File/Edit/View/Window/Help).
    Menu.setApplicationMenu(null);
    ensureDefaultAutoStart();
    initToolbar();
    initWifi();
    createWindow();
    createTray();
    setupAutoUpdate({
      getWindow: () => mainWindow,
      beforeQuit: () => {
        isQuitting = true;
        saveBounds();
        saveTabsBeforeQuit();
      },
      onPending: (version) => {
        refreshTrayMenu();
        refreshToolbar();
        for (const v of allTabs()) if (!v.webContents.isDestroyed()) v.webContents.send("gence:update-ready", version);
      },
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showWindow();
    });
  });

  app.on("before-quit", () => {
    isQuitting = true;
    saveTabsBeforeQuit();
  });

  // Khong tu thoat khi dong cua so (chay ngam o tray).
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      // Van giu tray tren Windows; chi thoat khi user chon Thoat.
    }
  });
}
