import { getLocale } from "next-intl/server";

// Each rotating word shows for STEP seconds; the last one stays, then the page fades in at END.
const START = 0.75;
const STEP = 0.62;

// Our own lines (client 2026-11-29: «خلها زي طريقة منزل بس على هويتنا حط كم جملة»): a fixed first line, then
// questions that flip one after another and settle on the answer.
const LINES = {
  ar: { lead: "بيت العمر", flips: ["بعيد؟", "غالي؟", "محيّرك؟"], last: "صار أقرب!" },
  en: { lead: "Your dream home", flips: ["too far?", "too pricey?", "confusing?"], last: "now closer!" },
};

/**
 * Opening page on the home page. Client 2026-11-29: like mnzil.com's opener but in our identity: white page, the
 * fixed line in white on the site's charcoal (so it fades into the dark hero photo) and, inside a translucent box like the site's buttons, words that flip up one after another and land on the answer;
 * the brand mark comes in under it, then the page fades onto the site. Pure CSS so it never waits for JavaScript.
 * The inline script shows it once per browser session, on the home page only, and lets a tap skip it.
 */
export async function Splash() {
  const L = LINES[(await getLocale()) === "en" ? "en" : "ar"];
  const words = [...L.flips, L.last];
  const lastAt = START + STEP * L.flips.length;
  const END = lastAt + 1.5;
  return (
    <>
      <script
        dangerouslySetInnerHTML={{
          __html: `try{var h=location.pathname.split("/").filter(Boolean).length<2;if(!h||sessionStorage.getItem("bsSplash")){var s=document.createElement("style");s.textContent=".bs-splash{display:none!important}";document.head.appendChild(s)}else sessionStorage.setItem("bsSplash","1")}catch(e){}`,
        }}
      />
      <style>{`
        .bs-splash{position:fixed;inset:0;z-index:2000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;padding:24px;
          background:#333;color:#fff;text-align:center;cursor:pointer;font-family:var(--font-crm-body),Tahoma,sans-serif;
          animation:bs-fade .55s ease ${END}s forwards}
        .bs-splash.bs-skip{animation:bs-fade .3s ease forwards}
        .bs-lines{display:flex;flex-direction:column;align-items:center;gap:6px;font-weight:700;font-size:clamp(2.4rem,8.5vw,5.4rem);line-height:1.25}
        .bs-lead{animation:bs-up .7s cubic-bezier(.2,.7,.2,1) .1s both}
        .bs-box{position:relative;display:grid;padding:.05em .5em .12em;border-radius:.42em;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.14);overflow:hidden;
          animation:bs-pop .6s cubic-bezier(.2,.7,.2,1) .35s both}
        .bs-w{grid-area:1/1;opacity:0;transform:translateY(105%)}
        .bs-w.flip{color:rgba(255,255,255,.55)}
        .bs-w.last{color:#fff;position:relative}
        .bs-w.last:after{content:"";position:absolute;inset-inline:8%;bottom:.04em;height:.09em;border-radius:9px;background:#b8b8b8;
          transform:scaleX(0);transform-origin:right;animation:bs-line .5s cubic-bezier(.2,.7,.2,1) ${lastAt + 0.35}s forwards}
        .bs-mark{width:clamp(42px,5.5vw,58px);height:auto;opacity:0;animation:bs-up .6s cubic-bezier(.2,.7,.2,1) ${lastAt + 0.25}s forwards}
        ${words.map((_, i) => {
          const at = START + STEP * i;
          return i < words.length - 1
            ? `.bs-w.n${i}{animation:bs-in .32s cubic-bezier(.2,.7,.2,1) ${at}s forwards, bs-out .28s cubic-bezier(.6,0,.8,.4) ${at + STEP - 0.24}s forwards}`
            : `.bs-w.n${i}{animation:bs-in .38s cubic-bezier(.2,.7,.2,1) ${at}s forwards}`;
        }).join("\n")}
        @keyframes bs-in{from{opacity:0;transform:translateY(105%)}to{opacity:1;transform:none}}
        @keyframes bs-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(-105%)}}
        @keyframes bs-up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
        @keyframes bs-pop{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:none}}
        @keyframes bs-line{to{transform:scaleX(1)}}
        @keyframes bs-fade{to{opacity:0;visibility:hidden}}
        @media (prefers-reduced-motion:reduce){
          .bs-splash{animation:bs-fade .4s ease 1.6s forwards}
          .bs-lead,.bs-box,.bs-mark,.bs-w{animation:none!important;opacity:1;transform:none}
          .bs-w:not(.last){display:none}
          .bs-w.last:after{animation:none;transform:none}
        }
      `}</style>
      <div className="bs-splash" aria-hidden>
        <div className="bs-lines">
          <span className="bs-lead">{L.lead}</span>
          <span className="bs-box">
            {words.map((w, i) => (
              <span key={w} className={`bs-w n${i} ${i === words.length - 1 ? "last" : "flip"}`}>{w}</span>
            ))}
          </span>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="bs-mark" src="/brand/logo-mark-hd-white.png" alt="" />
      </div>
      <script
        dangerouslySetInnerHTML={{
          __html: `(function(){var e=document.querySelector(".bs-splash");if(e)e.addEventListener("click",function(){e.classList.add("bs-skip")})})()`,
        }}
      />
    </>
  );
}
