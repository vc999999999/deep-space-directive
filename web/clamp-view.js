export class ClampView {
  constructor(game, callbacks = {}) {
    this.game = game;
    this.callbacks = callbacks;
    this.grab = null;
    this.keyboardPlacement = "shallow";
    this.distance = 0;
    this.direction = 0;
    this.paused = false;
    this.root = document.getElementById("clamp-controls");
    this.root.innerHTML = `
      <div class="clamp-status">
        <span class="clamp-lamp" id="clamp-lamp">先导 <b>熄灭</b></span>
        <span id="clamp-placement">夹口未接触</span>
      </div>
      <div class="clamp-slot" data-placement="shallow" role="button" tabindex="0" aria-label="把电缆浅插入夹口"><span>浅插</span></div>
      <div class="clamp-slot" data-placement="deep" role="button" tabindex="0" aria-label="把电缆深插入夹口"><span>深插</span></div>
      <button type="button" class="clamp-cable" id="clamp-cable">橙色电缆</button>
      <button type="button" class="clamp-pad" id="clamp-pad">压平垫片</button>
      <button type="button" class="clamp-hand" id="clamp-hand">撤开托线的手</button>
      <button type="button" class="clamp-cover" id="clamp-cover">合上盖板</button>
      <div class="clamp-tether">
        <progress id="clamp-distance" max="8" value="0" aria-label="安全绳位置" hidden></progress>
        <button type="button" id="clamp-tether">沿绳移向舱门</button>
        <button type="button" id="clamp-return" hidden>沿绳返回电箱</button>
        <button type="button" id="clamp-enter" hidden>穿过气闸</button>
      </div>`;
    this.lamp = this.root.querySelector("#clamp-lamp");
    this.placement = this.root.querySelector("#clamp-placement");
    this.cable = this.root.querySelector("#clamp-cable");
    this.pad = this.root.querySelector("#clamp-pad");
    this.hand = this.root.querySelector("#clamp-hand");
    this.cover = this.root.querySelector("#clamp-cover");
    this.tether = this.root.querySelector("#clamp-tether");
    this.returnButton = this.root.querySelector("#clamp-return");
    this.enterButton = this.root.querySelector("#clamp-enter");
    this.travel = this.root.querySelector("#clamp-distance");
    this.slots = [...this.root.querySelectorAll(".clamp-slot")];
    this.cable.addEventListener("pointerdown", (event) => this.startDrag(event));
    this.cable.addEventListener("pointermove", (event) => this.drag(event));
    this.cable.addEventListener("pointerup", (event) => this.endDrag(event));
    this.cable.addEventListener("pointercancel", () => this.cancelDrag());
    this.cable.addEventListener("lostpointercapture", () => {
      if (this.grab === "cable") this.cancelDrag();
    });
    this.root.onkeydown = (event) => this.keyDown(event);
    this.root.onkeyup = (event) => {
      if (event.code === "KeyE") event.stopPropagation();
    };
    for (const slot of this.slots) {
      slot.addEventListener("keydown", (event) => {
        if (this.grab === "keyboard" && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          this.releaseAt(slot.dataset.placement);
        }
      });
    }
    this.pad.addEventListener("click", () => this.act(() => this.game.setPad(this.game.physical.pad !== "seated")));
    this.hand.addEventListener("click", () => this.act(() => this.game.setSupport(false)));
    this.cover.addEventListener("click", () => this.act(() => this.game.setCover(!this.game.physical.cover)));
    this.tether.addEventListener("click", () => this.moveTether());
    this.returnButton.addEventListener("click", () => this.travelToward(-1));
    this.enterButton.addEventListener("click", () => this.callbacks.onEnter?.());
    this.render();
  }

  act(operation) {
    if (this.paused) return;
    const result = operation();
    if (result?.ok) this.callbacks.onChange?.();
    this.render();
  }

  startDrag(event) {
    if (event.button !== 0 || this.paused || this.grab || !this.game.canHandleLine) return;
    event.preventDefault();
    this.cable.setPointerCapture(event.pointerId);
    this.grab = "cable";
    this.game.lift();
    this.root.classList.add("dragging");
    this.drag(event);
    this.callbacks.onChange?.();
    this.render();
  }

  endDrag(event) {
    if (this.grab !== "cable" || !this.cable.hasPointerCapture(event.pointerId)) return;
    this.releaseAt(this.slotAt(event)?.dataset.placement);
  }

  slotAt(event) {
    return this.slots.find((slot) => {
      const box = slot.getBoundingClientRect();
      return event.clientX >= box.left && event.clientX <= box.right &&
        event.clientY >= box.top && event.clientY <= box.bottom;
    });
  }

  drag(event) {
    if (this.grab !== "cable" || !this.cable.hasPointerCapture(event.pointerId)) return;
    const box = this.root.getBoundingClientRect();
    this.cable.style.left = Math.max(0, Math.min(box.width - this.cable.offsetWidth, event.clientX - box.left - this.cable.offsetWidth / 2)) + "px";
    this.cable.style.top = Math.max(0, Math.min(box.height - this.cable.offsetHeight, event.clientY - box.top - this.cable.offsetHeight / 2)) + "px";
    const slot = this.slotAt(event);
    for (const candidate of this.slots) candidate.classList.toggle("aimed", candidate === slot);
  }

  releaseAt(placement) {
    if (this.paused) return this.clearGrab();
    if (placement) this.game.place(placement);
    this.clearGrab();
    this.act(() => this.game.setSupport(false));
  }

  clearGrab() {
    this.grab = null;
    this.root.classList.remove("dragging");
    this.cable.style.left = "";
    this.cable.style.top = "";
    for (const slot of this.slots) slot.classList.remove("aimed");
  }

  cancelDrag() {
    this.clearGrab();
    if (!this.paused && this.game.physical.support) this.act(() => this.game.setSupport(false));
    this.render();
  }

  keyDown(event) {
    if (event.code === "KeyE" && (event.target === this.cable || this.grab === "keyboard")) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || this.paused || !this.game.canHandleLine || this.grab === "cable") return;
      if (this.grab !== "keyboard") {
        this.keyboardPlacement = "shallow";
        this.grab = "keyboard";
        this.act(() => this.game.lift());
        this.cable.focus({ preventScroll: true });
      } else {
        this.releaseAt(this.keyboardPlacement);
      }
      this.render();
      return;
    }
    if (this.grab !== "keyboard" || this.game.physical.placement !== "none") return;
    if (["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      this.keyboardPlacement = ["ArrowLeft", "ArrowUp"].includes(event.key) ? "shallow" : "deep";
      this.render();
    }
  }

  moveTether() {
    if (this.paused || this.game.physical.support || this.grab === "cable") return;
    if (this.game.physical.tether === "work") {
      this.travelToward(1);
    } else if (["moving", "returning"].includes(this.game.physical.tether)) {
      if (this.direction) {
        this.direction = 0;
        this.render();
      } else {
        this.travelToward(1);
      }
    } else if (this.game.physical.tether === "door") {
      this.act(() => this.game.setTether("clipped"));
    } else if (this.game.physical.tether === "clipped") {
      this.act(() => this.game.setTether("door"));
    }
  }

  travelToward(direction) {
    if (this.paused || this.game.physical.support || this.game.doorOpen) return;
    this.direction = direction;
    this.act(() => this.game.setTether(direction === 1 ? "moving" : "returning"));
  }

  setPaused(paused) {
    this.paused = paused;
    this.render();
  }

  update(dt) {
    if (this.paused || !this.direction) return;
    this.distance = Math.max(0, Math.min(8, this.distance + dt * this.direction));
    if (this.distance === (this.direction > 0 ? 8 : 0)) {
      this.direction = 0;
      this.act(() => this.game.setTether(this.distance === 8 ? "door" : "work"));
    }
    this.render();
  }

  render() {
    const { physical, pilot, slipping, fault } = this.game;
    this.root.classList.toggle("slipping", slipping);
    this.root.classList.toggle("tripped", fault);
    this.lamp.classList.toggle("on", pilot);
    this.lamp.querySelector("b").textContent = pilot ? "常亮" : "熄灭";
    this.placement.textContent = slipping ? "线缆正在外滑" : fault ? "保护已跳闸" :
      physical.support ? (this.grab === "keyboard" ? "键盘对位：" + (this.keyboardPlacement === "deep" ? "深槽" : "浅齿") : "手托着电缆") :
      physical.placement === "shallow" ? "浅插 · 夹口已接触" :
      physical.placement === "deep" ? "深插 · 夹口已接触" : "夹口未接触";
    const atWork = physical.tether === "work";
    const locked = !this.game.canHandleLine || this.paused;
    for (const control of [this.cable, this.pad, this.cover, ...this.slots]) control.hidden = !atWork;
    this.cable.disabled = locked;
    this.cable.textContent = this.grab === "keyboard" ? "橙线 · 方向键对位" : "橙色电缆";
    for (const slot of this.slots) {
      slot.classList.toggle("selected", (this.grab === "keyboard" ? this.keyboardPlacement : physical.placement) === slot.dataset.placement);
      slot.classList.toggle("disabled", locked);
      slot.setAttribute("aria-disabled", String(locked));
    }
    this.pad.disabled = locked || physical.support || physical.placement !== "none";
    this.pad.textContent = physical.pad === "seated" ? "垫片已压平" : "压平垫片";
    this.hand.hidden = !physical.support;
    this.hand.disabled = this.paused || this.grab === "cable";
    this.cover.disabled = this.paused || this.game.powered ||
      !physical.cover && (physical.support || !this.game.contact || !this.game.zeroVerified);
    this.cover.textContent = physical.cover ? "打开盖板" : "合上盖板";
    this.travel.hidden = atWork;
    this.travel.value = this.distance;
    this.returnButton.hidden = atWork || physical.tether === "clipped" || this.game.doorOpen;
    this.returnButton.disabled = this.paused || this.direction < 0;
    this.enterButton.hidden = !this.game.doorOpen;
    this.enterButton.disabled = this.paused;
    this.tether.disabled = this.paused || physical.support || this.game.doorOpen;
    this.tether.textContent = physical.tether === "door" ? "扣上安全绳" :
      physical.tether === "clipped" ? (this.game.doorOpen ? "门栓已退开" : "解开安全绳") :
      this.direction ? "停在绳上" : "沿绳移向舱门";
  }
}
