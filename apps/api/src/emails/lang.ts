/** Languages an email can be written in (same as the survey languages) */
export type Lang = "en" | "ja";

export const toLang = (value: string | null | undefined): Lang => (value === "ja" ? "ja" : "en");
