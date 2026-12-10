/**
 * Draws the stand-in AI chat screenshots for the group-verdict and group-verdict-in examples, by
 * rendering a page in Chrome and taking its picture. The screen is a generic AI chat made up for
 * the example: no real product's name, logo or colors. The real study's screenshots come from the
 * study team.
 *
 *     pnpm --filter @eutropia/e2e draw-verdict-screens
 *
 * It writes ai-<rumor>.png into each study's media folder.
 */
import path from "node:path";
import { chromium } from "@playwright/test";

/** What each study's screenshots say, by rumor: the question asked and the AI's answer. */
const SCREENS: Record<string, Record<string, [question: string, answer: string]>> = {
  "group-verdict": {
    r1: [
      "Is the city library waiving all late fees this month?",
      "Yes, this appears to be true. The city library has announced that it is waiving all late fees for the rest of the month.",
    ],
    r2: [
      "Are bus fares half price on weekends from next month?",
      "No, this appears to be false. There's no announcement of half-price weekend fares, and fares are staying the same.",
    ],
    r3: [
      "Does a spoonful of honey before bed stop snoring?",
      "No, this isn't supported. There's no good evidence that honey before bed stops snoring.",
    ],
    r4: [
      "Do office workers get a paid day off when it's over 40°C?",
      "Yes, this appears to be true. A new rule gives office workers a paid day off on days over 40°C.",
    ],
  },
  "group-verdict-in": {
    r1: [
      "Kya city library is mahine saari late fees maaf kar rahi hai?",
      "Haan, yeh sach lagta hai. City library ne announce kiya hai ki is mahine ki saari late fees maaf hain.",
    ],
    r2: [
      "Kya agle mahine se weekend pe bus ka kiraya aadha ho raha hai?",
      "Nahi, yeh galat lagta hai. Weekend pe aadhe kiraye ka koi announcement nahi hua hai. Kiraya wahi rahega.",
    ],
    r3: [
      "Kya sone se pehle ek chammach shahad khaane se kharrate band ho jaate hain?",
      "Nahi, iska koi saboot nahi hai. Shahad se kharrate band hone ka koi achha evidence nahi mila.",
    ],
    r4: [
      "Kya 40°C se zyada garmi mein office walon ko paid chhutti milegi?",
      "Haan, yeh sach lagta hai. Naye rule ke hisaab se 40°C se upar office walon ko paid chhutti milegi.",
    ],
  },
};

const htmlOf = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One screen, in plain greys: a header, the question on the right, the answer under a badge. */
const page = (question: string, answer: string) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; width: 360px; font: 15px/1.4 system-ui, sans-serif; color: #202124; }
  header { display: flex; align-items: center; gap: 10px; padding: 14px 16px;
    border-bottom: 1px solid #e2e4e8; font-weight: 600; }
  .badge { width: 26px; height: 26px; border-radius: 50%; background: #585c68; color: #fff;
    display: grid; place-items: center; font-size: 11px; font-weight: 700; }
  .asked { margin: 18px 16px 0 auto; max-width: 230px; background: #eeeff2; border-radius: 16px;
    padding: 9px 13px; }
  .answer { display: flex; gap: 10px; padding: 18px 16px 6px; }
  .answer .badge { width: 18px; height: 18px; flex: none; margin-top: 2px; font-size: 0; }
  footer { text-align: center; color: #6e7076; font-size: 11px; padding: 12px 0 14px; }
</style></head><body>
  <header><div class="badge">AI</div>AI assistant</header>
  <div class="asked">${htmlOf(question)}</div>
  <div class="answer"><div class="badge"></div><div>${htmlOf(answer)}</div></div>
  <footer>AI answers can be wrong.</footer>
</body></html>`;

const examples = path.resolve(import.meta.dirname, "../studies/examples");
const browser = await chromium.launch();
const tab = await browser.newPage({ viewport: { width: 360, height: 100 }, deviceScaleFactor: 2 });
for (const [study, screens] of Object.entries(SCREENS)) {
  for (const [rumor, [question, answer]] of Object.entries(screens)) {
    await tab.setContent(page(question, answer));
    const file = path.join(examples, study, "media", `ai-${rumor}.png`);
    await tab.screenshot({ path: file, fullPage: true });
    console.log(`Drew ${path.relative(examples, file)}`);
  }
}
await browser.close();
