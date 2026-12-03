// Positions on the unseated panel in survey-panel.webp, in source pixels.
const overview = { x: 170, y: 0, width: 1475, height: 941 };
const bypass = { x: 544, y: 670 };
const sockets = {
  A: { x: 1004, y: 196, rx: 146, ry: 145, wear: "金属环的下缘还泛着灰光，环外的漆面完整。" },
  B: { x: 1004, y: 492, rx: 143, ry: 138, wear: "护圈上有浅擦痕，边缘仍能看见反光。" },
  C: { x: 1005, y: 778, rx: 145, ry: 136, wear: "护圈的亮边连续，周围的漆面颜色均匀。" },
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
  // A heat-stained rim catches sunlight even on the shadowed side of the case.
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = "#a46a38ad";
  ctx.lineWidth = 0.065;
  ctx.beginPath();
  ctx.arc(0, 0, 0.9, 0.38, 1.38);
  ctx.stroke();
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

export class InspectionView {
  constructor(onInspect, onLook) {
    this.onInspect = onInspect;
    this.onLook = onLook;
    this.target = null;
    this.map = document.getElementById("inspection-map");
    this.hotspot = document.getElementById("inspection-hotspot");
    this.panel = document.getElementById("inspection-view");
    this.frame = document.getElementById("panel-frame");
    this.canvas = document.getElementById("inspection-image");
    this.detailImage = document.getElementById("inspection-detail-image");
    this.ports = document.getElementById("inspection-ports");
    this.closeButton = document.getElementById("inspection-close");
    this.back = document.getElementById("inspection-back");
    this.title = document.getElementById("inspection-title");
    this.evidence = document.getElementById("inspection-evidence");
    this.hotspot.addEventListener("click", () => this.open());
    this.closeButton.addEventListener("click", () => this.close());
    this.back.addEventListener("click", () => this.showOverview(this.port));
    const positionOnPanel = (element, point) => {
      element.style.left = (100 * (point.x - overview.x)) / overview.width + "%";
      element.style.top = (100 * (point.y - overview.y)) / overview.height + "%";
    };
    for (const button of this.ports.querySelectorAll("button")) {
      const port = button.dataset.port;
      const socket = sockets[port];
      positionOnPanel(button, socket);
      button.style.width = `max(44px, ${200 * socket.rx / overview.width}%)`;
      button.style.height = `max(44px, ${200 * socket.ry / overview.height}%)`;
      button.addEventListener("click", () => this.inspect(port));
    }
    positionOnPanel(document.getElementById("bypass-label"), bypass);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.isOpen && !event.isComposing && document.getElementById("compose").hidden) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    });
    this.photo = new Image();
    this.loadPhoto();
  }

  loadPhoto() {
    if (!this.loading) {
      this.photo.src = "assets/survey-panel.webp";
      this.loading = this.photo.decode().then(() => {
        this.paintPanel();
        return true;
      }, () => {
        this.loading = null;
        return false;
      });
    }
    return this.loading;
  }

  preparePanel(panel) {
    this.faultPort = Object.keys(sockets).find((port) => panel.inspect(port));
    this.paintPanel();
  }

  paintPanel() {
    if (!this.faultPort || !this.photo.naturalWidth) return;
    this.frame.width = this.photo.naturalWidth;
    this.frame.height = this.photo.naturalHeight;
    const ctx = this.frame.getContext("2d");
    ctx.drawImage(this.photo, 0, 0);
    ctx.font = "bold 32px Menlo, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#282b2ae0";
    for (const [port, socket] of Object.entries(sockets))
      ctx.fillText(port, socket.x - socket.rx - 17, socket.y);
    drawScorch(ctx, sockets[this.faultPort]);
    this.draw();
  }

  get isOpen() {
    return !this.panel.hidden;
  }

  setTarget(target) {
    if (this.target === target) return;
    const focused = document.activeElement === this.hotspot || this.panel.contains(document.activeElement);
    this.target = target;
    this.close();
    this.map.hidden = !target;
    if (target) {
      const clamp = target === "clamp";
      this.hotspot.querySelector("span").textContent = clamp ? "线夹 ↗" : "HXB-4 ↗";
      this.hotspot.setAttribute("aria-label", clamp ? "查看线夹垫胶" : "靠近查看 HXB-4 接线箱");
    } else if (focused) {
      document.getElementById("work").focus({ preventScroll: true });
    }
  }

  open() {
    if (!this.target || this.isOpen) return;
    this.onLook();
    this.panel.hidden = false;
    this.map.hidden = true;
    this.hotspot.setAttribute("aria-expanded", "true");
    if (this.target === "clamp") this.showClamp();
    else this.showOverview("A");
  }

  close() {
    if (!this.isOpen) return;
    const returnFocus = this.target && this.panel.contains(document.activeElement);
    this.panel.hidden = true;
    this.map.hidden = !this.target;
    this.hotspot.setAttribute("aria-expanded", "false");
    this.port = null;
    this.detailImage.hidden = true;
    this.evidence.textContent = "";
    if (returnFocus) this.hotspot.focus({ preventScroll: true });
  }

  showClamp() {
    this.title.textContent = "线夹垫胶";
    this.evidence.textContent = "黄胶垫翘出夹口，夹扣还差一格，橙色电缆和压片之间留着缝。";
    this.ports.hidden = true;
    this.back.hidden = true;
    this.detailImage.hidden = false;
    this.closeButton.focus({ preventScroll: true });
  }

  showOverview(focusPort) {
    this.port = null;
    this.title.textContent = "HXB-4 接线箱";
    this.evidence.textContent = "侧面三个圆口从上到下是 A、B、C。橙色接头接白色正面下方的备用入口。";
    this.ports.hidden = false;
    this.back.hidden = true;
    this.detailImage.hidden = true;
    this.draw();
    this.ports.querySelector('[data-port="' + focusPort + '"]').focus({ preventScroll: true });
  }

  inspect(port) {
    if (!this.isOpen || this.target === "clamp") return;
    this.port = port;
    this.onLook?.();
    const burned = this.onInspect(port);
    this.title.textContent = "HXB-4 / " + port + " 口";
    this.ports.hidden = true;
    this.back.hidden = false;
    this.evidence.textContent = port + " 口 · " + (burned
      ? "金属环右下缘发黑，焦痕一直拖到环外的漆面。"
      : sockets[port].wear);
    this.draw();
    this.back.focus({ preventScroll: true });
  }

  draw() {
    if (this.target !== "survey" || !this.isOpen || !this.faultPort || !this.photo.naturalWidth) return;
    const ctx = this.canvas.getContext("2d");
    const socket = sockets[this.port];
    const height = socket ? socket.ry * 3.7 : overview.height;
    const scale = this.canvas.height / height;
    const x = socket ? socket.x - this.canvas.width / scale / 2 : overview.x;
    const y = socket ? Math.max(0, Math.min(this.frame.height - height, socket.y - height / 2)) : overview.y;
    ctx.resetTransform();
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
    ctx.drawImage(this.frame, 0, 0);
  }
}
