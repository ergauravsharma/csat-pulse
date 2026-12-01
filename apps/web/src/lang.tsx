/**
 * English / Japanese for the DSAT category labels (the Tokyo site works in
 * Japanese, as in v2). Tokyo users start in Japanese; anyone can switch.
 * The choice is remembered in this browser (localStorage, if available).
 */
import { createContext, useContext, useState, type ReactNode } from "react";
import type { DsatCategory } from "@csat-pulse/shared";

export type Lang = "en" | "ja";

const KEY = "csat-pulse.lang";

function readSaved(): Lang | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === "en" || v === "ja" ? v : null;
  } catch {
    return null; // storage can be blocked (private mode, embedded pages)
  }
}

const LangContext = createContext<{ lang: Lang; setLang(l: Lang): void } | null>(null);

export function LangProvider({ defaultLang, children }: { defaultLang: Lang; children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => readSaved() ?? defaultLang);
  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      window.localStorage.setItem(KEY, l);
    } catch {
      /* not saved: fine, it still works for this visit */
    }
  };
  return <LangContext.Provider value={{ lang, setLang }}>{children}</LangContext.Provider>;
}

export function useLang() {
  const value = useContext(LangContext);
  if (!value) throw new Error("useLang() must be used inside <LangProvider>");
  return value;
}

/** A category's label in the chosen language */
export function label(c: Pick<DsatCategory, "labelEn" | "labelJa">, lang: Lang): string {
  return lang === "ja" ? c.labelJa : c.labelEn;
}

export function LangToggle() {
  const { lang, setLang } = useLang();
  return (
    <span className="lang-toggle">
      <button type="button" className={lang === "en" ? "on" : ""} onClick={() => setLang("en")}>
        EN
      </button>
      <button type="button" className={lang === "ja" ? "on" : ""} onClick={() => setLang("ja")}>
        日本語
      </button>
    </span>
  );
}
