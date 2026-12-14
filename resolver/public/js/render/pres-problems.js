/* Port of ICPC Tools ProblemSummaryPresentation and ProblemSummary. */
import { javaFont, stringWidth, drawString } from "./java-text.js";
import { Color, ICPCColors, JColor, contrastColor, fillRoundRect, drawRoundRect } from "./java-graphics.js";
import { JavaPresentation } from "./presentation-java.js";
import { problemColor } from "./pres-charts.js";

const trunc = Math.trunc, f32 = Math.fround;

class ProblemSummary {
  constructor(r, problem) {
    this.r = r;
    this.problem = problem;
    if (problem) {
      const p = problemColor(problem);
      this.color = new JColor(p.r, p.g, p.b);
      this.outlineColor = p.r === 255 && p.g === 255 && p.b === 255 && p.a === 255 ? Color.DARK_GRAY : contrastColor(p);
      this.brightColor = this.color.brighter();
      this.darkBgColor = new JColor(trunc(p.r / 3), trunc(p.g / 3), trunc(p.b / 3));
    }
    // FRACTIONALMETRICS_ON is set by the presentation before painting.
    this.bigFont = javaFont(trunc((r.height * 5) / 6), true, true);
    this.font = javaFont(trunc(r.height / 8), true, true);
    this.stats = null;
  }
  draw(g, c, x, y, w, h, arc, s) {
    fillRoundRect(g, x, y, w, h, arc, arc, c);
    drawString(g, this.font, s, x + trunc((w - stringWidth(g, this.font, s)) / 2), y + trunc((h + this.font.ascent) / 2) - 1, Color.WHITE.css());
  }
  paint(g, words) {
    const r = this.r, ARC = trunc((r.width + r.height) / 50);
    g.translate(r.x, r.y);
    fillRoundRect(g, 0, 0, r.width, r.height, ARC, ARC, this.color || Color.BLACK);
    if (this.problem) drawRoundRect(g, 0, 0, r.width, r.height, ARC, ARC, Color.LIGHT_GRAY, { width: 1.5 });
    const margin = trunc(r.height / 20);
    if (this.problem) {
      const fm = this.bigFont, s = this.problem.label;
      for (let i = -1; i < 2; i++)
        for (let j = -1; j < 2; j++) if (i !== 0 && j !== 0) drawString(g, fm, s, margin + i, margin + j + fm.ascent, this.outlineColor.css());
      drawString(g, fm, s, margin, margin + fm.ascent, this.brightColor.css());
    }
    const fm = this.font, margin2 = trunc(r.height / 15), w = trunc((r.width * 3) / 9) - margin * 2, x = r.width - margin - w - margin2,
      y = margin + margin2, h = trunc((r.height - margin * 2 - margin2 * 3 - margin2 * 2) / 4), arc2 = trunc(w / 10);
    const stats = this.stats;
    if (!stats) {
      const gray = Color.LIGHT_GRAY.css();
      [words.attempts || "Attempts", words.accepted || "Accepted", words.rejected || "Rejected", words.ftsTime || "First to Solve time"]
        .forEach((s, i) => drawString(g, fm, s, x + w - stringWidth(g, fm, s), y + (h + margin2) * i + fm.ascent, gray));
      return;
    }
    if (stats[0] > 0 || stats[1] > 0 || stats[2] > 0 || stats[3] > -1)
      fillRoundRect(g, x - margin2, y - margin2, w + margin2 * 2, h * 4 + margin2 * 3 + margin2 * 2, ARC, ARC, this.darkBgColor);
    if (stats[0] > 0) this.draw(g, ICPCColors.PENDING[5], x, y, w, h, arc2, String(stats[0]));
    if (stats[1] > 0) this.draw(g, ICPCColors.SOLVED[5], x, y + h + margin2, w, h, arc2, String(stats[1]));
    if (stats[2] > 0) this.draw(g, ICPCColors.FAILED[5], x, y + (h + margin2) * 2, w, h, arc2, String(stats[2]));
    if (stats[3] > -1) {
      this.draw(g, ICPCColors.FIRST_TO_SOLVE[5], x, y + (h + margin2) * 3, w, h, arc2, String(stats[3]));
      drawRoundRect(g, x, y + (h + margin2) * 3, w, h, arc2, arc2, ICPCColors.SOLVED_COLOR, { width: 1.5 });
    }
  }
}

const MARGIN = 5, FLY_IN = 250;

export class ProblemSummaryPresentation extends JavaPresentation {
  getRepeat() {
    return this.probs ? this.probs.length * 1000 + 5000 : 5000;
  }
  setSize(w, h) {
    super.setSize(w, h);
    const problems = this.getContest().getProblems(), GAP = trunc(h / 50), numProblems = problems.length;
    if (!numProblems) {
      this.probs = null;
      return;
    }
    let rows = numProblems >= 12 ? 4 : numProblems >= 9 ? 3 : numProblems >= 4 ? 2 : 1;
    if (w < h) {
      // The original cards size their text from their height. Keep them landscape on a portrait display.
      const columns = Math.max(1, Math.round(Math.sqrt(((numProblems + 1) * w) / (h * (16 / 9)))));
      rows = Math.ceil((numProblems + 1) / columns);
    }
    const numPerRow = Math.ceil((numProblems + 1) / rows), wid = trunc((w - MARGIN * 2 - GAP * (numPerRow - 1)) / numPerRow),
      hei = trunc((h - MARGIN * 2 - GAP * (rows - 1)) / rows);
    this.probs = Array.from({ length: numProblems + 1 }, (_, i) => new ProblemSummary(
      { x: MARGIN + (i % numPerRow) * (wid + GAP), y: MARGIN + trunc(i / numPerRow) * (hei + GAP), width: wid, height: hei },
      i < numProblems ? problems[i] : null));
  }
  paint(g) {
    if (!this.probs) return;
    const contest = this.getContest(), timeMs = this.getRepeatTimeMs();
    for (let i = 0; i < this.probs.length; i++) {
      if (timeMs <= i * FLY_IN) break;
      if (this.probs[i].problem) {
        const stats = [0, 0, 0, -1];
        for (const team of contest.c.teams || []) {
          const r = contest.getResult(team, i);
          stats[0] += r.numSubmissions;
          if (r.firstToSolve) stats[3] = r.contestTimeMin;
          if (r.status === "SOLVED") {
            stats[1]++;
            if (r.numJudged > 1) stats[2] += r.numJudged - 1;
          } else if (r.status === "FAILED") stats[2] += r.numJudged;
        }
        this.probs[i].stats = stats;
      }
      g.save();
      if (timeMs < (i + 1) * FLY_IN) {
        const f = f32((timeMs - f32(i * FLY_IN)) / FLY_IN), dx = trunc(f32(f32(1 - f) * this.width) / 30);
        g.globalAlpha = f;
        g.translate(dx, dx);
      }
      this.probs[i].paint(g, this.words);
      g.restore();
    }
  }
}
