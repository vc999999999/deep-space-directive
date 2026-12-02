// Exterior details only the operator can see. Crew state stays private to the ship.
const hash = (seed, salt) => {
  let h = 2166136261;
  for (const ch of String(seed) + ":" + salt) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return (h >>> 0) / 4294967296;
};

export class Exterior {
  constructor(seed) {
    const r = (salt) => hash(seed, salt);
    // Foam pad under the test clamp: previous shift's padding, now loose.
    this.foamPad = r("foam") > 0.35;
    // Safety tether condition near the anchor.
    const wear = r("tether");
    this.tether = wear > 0.66 ? "毛边" : wear > 0.33 ? "磨损" : "完好";
    // A previous shift's tag left clipped to the panel.
    this.tag = ["蓝", "黄", "无"][Math.floor(r("tag") * 3)];
    this.notes = [];
  }

  // What the operator reads when examining a detail. Returns null if not examinable.
  examine(id) {
    const found = {
      foam: this.foamPad
        ? "固定夹下垫着一块发黄的泡棉垫，边缘已经翘起，像是上一班留下的。"
        : "夹爪内侧是光的金属，没有垫层。",
      tether:
        this.tether === "毛边"
          ? "安全绳靠近锚点的一段编织层起毛，几根纤维已经散开。"
          : this.tether === "磨损"
            ? "安全绳外皮磨得发白，但编织层还完整。"
            : "安全绳从头到尾没有明显磨损。",
      tag: this.tag === "无"
        ? "面板上没有别的班组留下的标记。"
        : "面板角落夹着一枚" + this.tag + "色的值更牌，上面写着上一班的交接时间。",
    }[id];
    if (found && !this.notes.includes(id)) this.notes.push(id);
    return found || null;
  }
}
