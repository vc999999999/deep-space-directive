// Coordinates in the original 1920 × 1080 exterior photograph.
const overview = { x: 1418, y: 508, width: 276, height: 176 };
const sockets = {
  A: { x: 1454, y: 564, rx: 25, ry: 36, wear: "下缘露出一圈银色金属，内侧触针有光泽。" },
  B: { x: 1518, y: 593, rx: 29, ry: 39, wear: "插口下沿有浅擦痕，触针表面仍能看见反光。" },
  C: { x: 1591, y: 631, rx: 32, ry: 43, wear: "外圈的亮边连续，针脚间的绝缘面颜色均匀。" },
};

function drawScorch(ctx, socket) {
  ctx.save();
  ctx.translate(socket.x, socket.y);
  ctx.scale(socket.rx, socket.ry);
  ctx.globalCompositeOperation = "multiply";
  // Let the grain and the original edge of the rim show through the soot.
  const smudge = (x, y, width, height, core, fringe) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(width, height);
    const ash = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    ash.addColorStop(0, core);
    ash.addColorStop(0.55, fringe);
    ash.addColorStop(1, "rgba(71, 44, 29, 0)");
    ctx.fillStyle = ash;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  smudge(0.20, 0.83, 0.88, 0.59, "#281b14", "#7e614bba");
  smudge(0.41, 1.09, 0.55, 0.56, "#251e1a", "#705a4877");
  smudge(0.19, 1.33, 0.23, 0.46, "#544237b5", "#61524755");
  smudge(0.38, 0.66, 0.45, 0.28, "#201a18", "#514137a0");
  // Small pits follow the damaged arc across the metal lip.
  ctx.fillStyle = "#24201cba";
  for (let i = 0; i < 29; i++) {
    const angle = 0.73 + ((i * 31) % 29) / 28;
    const radius = 0.84 + ((i * 11) % 13) / 65;
    ctx.beginPath();
    ctx.arc(Math.cos(angle) * radius, Math.sin(angle) * radius, 0.016 + (i % 4) / 120, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.restore();
}

const examineItems = {
  foam: "垫胶",
  tether: "安全绳",
  tag: "值更牌",
  airlock: "气闸门",
};

export class InspectionView {
  constructor(onInspect, onExamine) {
    this.onInspect = onInspect;
    this.onExamine = onExamine;
    this.mode = "survey";
    this.available = false;
    this.map = document.getElementById("inspection-map");
    this.hotspot = document.getElementById("inspection-hotspot");
    this.panel = document.getElementById("inspection-view");
    this.canvas = document.getElementById("inspection-image");
    this.ports = document.getElementById("inspection-ports");
    this.examine = document.getElementById("inspection-examine");
    this.back = document.getElementById("inspection-back");
    this.title = document.getElementById("inspection-title");
    this.evidence = document.getElementById("inspection-evidence");
    this.hotspot.addEventListener("click", () => this.open());
    document.getElementById("inspection-close").addEventListener("click", () => this.close());
    this.back.addEventListener("click", () => this.showOverview(this.port));
    for (const button of this.ports.querySelectorAll("button")) {
      const port = button.dataset.port;
      button.style.left = (100 * (sockets[port].x - overview.x)) / overview.width + "%";
      button.style.top = (100 * (sockets[port].y - overview.y)) / overview.height + "%";
      button.addEventListener("click", () => this.inspect(port));
    }
    for (const button of this.examine.querySelectorAll("button")) {
      button.addEventListener("click", () => this.examineDetail(button.dataset.detail));
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.isOpen && !event.isComposing && document.getElementById("compose").hidden) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    });
    this.photo = new Image();
    this.photo.addEventListener("load", () => this.draw());
    this.photo.src = "assets/station.jpg";
  }

  setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.hotspot.querySelector("span").textContent = mode === "examine" ? "周边 ↗" : "HXB-4 ↗";
  }

  get isOpen() {
    return !this.panel.hidden;
  }

  setAvailable(available) {
    if (this.available === available) return;
    this.available = available;
    if (!available) this.close();
    this.map.hidden = !available || this.isOpen;
  }

  open() {
    if (!this.available || this.isOpen) return;
    this.panel.hidden = false;
    this.map.hidden = true;
    this.hotspot.setAttribute("aria-expanded", "true");
    if (this.mode === "examine") this.showExamine();
    else this.showOverview("A");
  }

  close() {
    if (!this.isOpen) return;
    const returnFocus = this.available && this.panel.contains(document.activeElement);
    this.panel.hidden = true;
    this.map.hidden = !this.available;
    this.hotspot.setAttribute("aria-expanded", "false");
    this.port = null;
    this.burned = false;
    this.examine.hidden = true;
    this.evidence.textContent = "";
    if (returnFocus) this.hotspot.focus({ preventScroll: true });
  }

  showExamine() {
    this.port = null;
    this.burned = false;
    this.title.textContent = "周边细查";
    this.evidence.textContent = "靠近才能看清的细节，选一个方向凑近看。";
    this.ports.hidden = true;
    this.examine.hidden = false;
    this.back.hidden = true;
    this.draw();
    this.examine.querySelector("button")?.focus({ preventScroll: true });
  }

  examineDetail(id) {
    if (!this.available || !this.isOpen) return;
    const text = this.onExamine?.(id);
    if (!text) return;
    this.title.textContent = "周边细查 / " + examineItems[id];
    this.evidence.textContent = examineItems[id] + " · " + text;
  }

  showOverview(focusPort) {
    this.port = null;
    this.burned = false;
    this.title.textContent = "HXB-4 接线箱";
    this.evidence.textContent = "选中一个端口，查看触针和金属环。";
    this.ports.hidden = false;
    this.examine.hidden = true;
    this.back.hidden = true;
    this.draw();
    this.ports.querySelector('[data-port="' + focusPort + '"]').focus({ preventScroll: true });
  }

  inspect(port) {
    if (!this.available || !this.isOpen) return;
    this.port = port;
    this.burned = this.onInspect(port);
    this.title.textContent = "HXB-4 / " + port + " 口";
    this.ports.hidden = true;
    this.back.hidden = false;
    this.evidence.textContent = port + " 口 · " + (this.burned
      ? "金属环右下缘发黑，焦痕从触针延到环外。"
      : sockets[port].wear);
    this.draw();
    this.back.focus({ preventScroll: true });
  }

  draw() {
    if (!this.isOpen || !this.photo.complete || !this.photo.naturalWidth) return;
    const ctx = this.canvas.getContext("2d");
    const socket = sockets[this.port];
    const height = socket ? socket.ry * 2.7 : overview.height;
    const scale = this.canvas.height / height;
    const x = socket ? socket.x - this.canvas.width / scale / 2 : overview.x;
    const y = socket ? socket.y - height * 0.47 : overview.y;
    ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
    ctx.drawImage(this.photo, 0, 0);
    if (socket && this.burned) drawScorch(ctx, socket);
  }
}
