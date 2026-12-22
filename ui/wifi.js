// Cua so Cong cu > Lay ma Wi-Fi cham cong (src/wifi.ts). Cau noi: window.genceWifi (src/wifi-preload.ts).
const w = window.genceWifi;
const $ = (id) => document.getElementById(id);

let ds = []; // DiemPhat[] tu main
let daCo = new Set(); // bssid da co trong danh muc
let suaDuoc = false; // quyen edit menu 1011
let docDuocDanhMuc = false;
const chon = new Set();
const ketQua = new Map(); // bssid -> 'da_them' | 'sai' | 'loi'

function trangThai(chu, kieu = "", nut = null) {
  const tt = $("tt");
  tt.className = "trang-thai" + (kieu ? " " + kieu : "");
  tt.replaceChildren();
  const s = document.createElement("span");
  s.className = "chu";
  s.textContent = chu;
  tt.append(s);
  if (nut) {
    const b = document.createElement("button");
    b.textContent = nut.chu;
    b.onclick = nut.bam;
    tt.append(b);
  }
}

function the(chu, lop) {
  const s = document.createElement("span");
  s.className = "the " + (lop || "");
  s.textContent = chu;
  return s;
}

function veBang() {
  const tb = $("dong");
  tb.replaceChildren();
  for (const d of ds) {
    const tr = document.createElement("tr");
    if (d.dang_noi) tr.className = "noi";
    const co = daCo.has(d.bssid) || ketQua.get(d.bssid) === "da_them";

    const tdc = document.createElement("td");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = chon.has(d.bssid);
    cb.disabled = co;
    cb.setAttribute("aria-label", "Chọn " + d.bssid);
    cb.onchange = () => {
      cb.checked ? chon.add(d.bssid) : chon.delete(d.bssid);
      capNhatNut();
    };
    tdc.append(cb);

    const ten = document.createElement("td");
    ten.className = "ten";
    if (d.ten) {
      ten.textContent = d.ten;
      ten.title = d.ten;
    } else {
      ten.textContent = "(ẩn tên)";
      ten.classList.add("an");
    }
    const ma = document.createElement("td");
    ma.className = "ma";
    ma.textContent = d.bssid;
    const bang = document.createElement("td");
    bang.textContent = d.bang || "-";
    const kenh = document.createElement("td");
    kenh.className = "so";
    kenh.textContent = d.kenh ?? "-";
    const cd = document.createElement("td");
    cd.className = "so";
    if (d.tin_hieu != null) {
      const v = document.createElement("span");
      v.className = "vach";
      const i = document.createElement("i");
      i.style.width = d.tin_hieu + "%";
      v.append(i);
      cd.append(v, d.tin_hieu + "%");
    } else cd.textContent = "-";
    const nhan = document.createElement("td");
    if (d.dang_noi) nhan.append(the("Đang nối", "noi"), " ");
    const kq = ketQua.get(d.bssid);
    if (kq === "da_them") nhan.append(the("Đã thêm", "co"));
    else if (daCo.has(d.bssid)) nhan.append(the("Đã có", "co"));
    else if (kq === "sai") nhan.append(the("Mã sai", "sai"));
    else if (kq === "loi") nhan.append(the("Chưa thêm được", "sai"));

    tr.append(tdc, ten, ma, bang, kenh, cd, nhan);
    tb.append(tr);
  }
  $("bang").hidden = ds.length === 0;
  capNhatNut();
}

function capNhatNut() {
  const n = [...chon].filter((b) => !daCo.has(b) && ketQua.get(b) !== "da_them").length;
  $("them").textContent = n ? `Thêm vào danh mục (${n})` : "Thêm vào danh mục";
  $("them").disabled = !n || !docDuocDanhMuc || !suaDuoc;
  $("chep").disabled = ds.length === 0;
  const chonDuoc = ds.filter((d) => !daCo.has(d.bssid) && ketQua.get(d.bssid) !== "da_them");
  $("tatca").checked = chonDuoc.length > 0 && chonDuoc.every((d) => chon.has(d.bssid));
  $("ghi").textContent = !docDuocDanhMuc
    ? ""
    : !suaDuoc
      ? "Thêm vào danh mục cần quyền sửa Danh mục chấm công."
      : `${ds.length} mã, ${ds.filter((d) => daCo.has(d.bssid)).length} mã đã có trong danh mục.`;
}

async function docDanhMuc() {
  const r = await w.danhMuc();
  if (r && r.ok && r.data && r.data.ok) {
    docDuocDanhMuc = true;
    daCo = new Set(r.data.bssid || []);
    suaDuoc = !!r.data.can_edit;
    for (const b of daCo) chon.delete(b);
    return null;
  }
  docDuocDanhMuc = false;
  if (r && r.ok && r.data && r.data.http === 403) return "Tài khoản chưa có quyền Danh mục chấm công - vẫn chép được mã.";
  if (r && r.ok && r.data && r.data.http === 401) return "Phiên ERP đã hết - đăng nhập lại trong app rồi bấm Lấy mã.";
  return "Chưa đọc được danh mục: mở ERP và đăng nhập trong Gence Desktop (tab đang chọn), rồi bấm Lấy mã.";
}

async function lay() {
  $("lay").disabled = true;
  trangThai("Đang đọc Wi-Fi...");
  ketQua.clear();
  const [q, loiDm] = await Promise.all([w.quet(), docDanhMuc()]);
  $("lay").disabled = false;
  if (!q || !q.ok) {
    ds = [];
    veBang();
    $("rong").hidden = true;
    if (q && q.ma === "vi_tri") trangThai("Bật Dịch vụ định vị (Location) của Windows rồi bấm Lấy mã.", "canh", { chu: "Mở cài đặt Vị trí", bam: () => w.moViTri() });
    else trangThai(q ? q.chu : "Không đọc được Wi-Fi.", "loi");
    return;
  }
  ds = q.ds;
  $("rong").hidden = ds.length > 0;
  $("rong").textContent = "Không bắt được Wi-Fi nào. Kiểm tra Wi-Fi của máy đang bật.";
  // Tích sẵn các mã cùng tên Wi-Fi đang nối, chưa có trong danh mục.
  chon.clear();
  const tenNoi = new Set(q.dang_noi.map((n) => n.ten).filter(Boolean));
  for (const d of ds) if (tenNoi.has(d.ten) && !daCo.has(d.bssid)) chon.add(d.bssid);
  veBang();
  const noi = q.dang_noi[0];
  const chu = noi ? `Đang nối "${noi.ten || "(ẩn tên)"}". Đã tích sẵn ${chon.size} mã cùng tên chưa có trong danh mục.` : "Máy chưa nối Wi-Fi nào - tích mã của Wi-Fi chấm công.";
  if (loiDm) trangThai(loiDm, "canh", { chu: "Thử lại", bam: lay });
  else trangThai(chu);
}

async function them() {
  const can = ds.filter((d) => chon.has(d.bssid) && !daCo.has(d.bssid) && ketQua.get(d.bssid) !== "da_them");
  if (!can.length) return;
  $("them").disabled = true;
  trangThai(`Đang thêm ${can.length} mã...`);
  const r = await w.them(can.map((d) => ({ bssid: d.bssid, ten: d.ten || undefined })));
  if (!r || !r.ok || !r.data || !Array.isArray(r.data.ket)) {
    trangThai("Chưa thêm được: mở ERP và đăng nhập trong Gence Desktop, rồi bấm lại.", "canh", { chu: "Thêm lại", bam: them });
    capNhatNut();
    return;
  }
  let duoc = 0;
  let quyen = false;
  let hetPhien = false;
  for (const k of r.data.ket) {
    if (k.ket === "da_them") (ketQua.set(k.bssid, "da_them"), duoc++);
    else if (k.ket === "da_co") daCo.add(k.bssid);
    else if (k.ket === "sai") ketQua.set(k.bssid, "sai");
    else if (k.ket === "khong_quyen") quyen = true;
    else if (k.ket === "het_phien") hetPhien = true;
    else ketQua.set(k.bssid, "loi");
    if (k.ket === "da_them" || k.ket === "da_co") chon.delete(k.bssid);
  }
  veBang();
  if (quyen) trangThai("Cần quyền sửa Danh mục chấm công để thêm.", "canh");
  else if (hetPhien) trangThai("Phiên ERP đã hết - đăng nhập lại trong app rồi bấm Thêm.", "canh");
  else if ([...ketQua.values()].some((v) => v === "loi")) trangThai(`Đã thêm ${duoc} mã. Còn mã chưa thêm được.`, "canh", { chu: "Thêm lại", bam: them });
  else trangThai(`Đã thêm ${duoc} mã vào danh mục.`);
}

$("lay").onclick = lay;
$("them").onclick = them;
$("chep").onclick = () => {
  const chonDs = ds.filter((d) => chon.has(d.bssid));
  const lay = chonDs.length ? chonDs : ds;
  w.chep(lay.map((d) => `${d.ten}\t${d.bssid}`).join("\n"));
  trangThai(`Đã chép ${lay.length} mã (tên Wi-Fi + mã, mỗi dòng một mã).`);
};
$("tatca").onchange = (e) => {
  for (const d of ds) {
    if (daCo.has(d.bssid) || ketQua.get(d.bssid) === "da_them") continue;
    e.target.checked ? chon.add(d.bssid) : chon.delete(d.bssid);
  }
  veBang();
};

lay();
