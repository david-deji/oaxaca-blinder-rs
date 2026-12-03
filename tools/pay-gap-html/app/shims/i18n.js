// i18n.js with both languages bundled (the app loads them as separate chunks over the network).
import { createI18n } from "vue-i18n";
import fr from "@app/locales/fr.json";
import en from "@app/locales/en.json";
import { currentLocale, registerLocaleLoader } from "./locale.js";

const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: currentLocale.value,
  fallbackLocale: "en",
  messages: { fr, en },
});
export async function ensureLocale(code) {
  return code === "en" ? "en" : "fr";
}
registerLocaleLoader(ensureLocale);
export default i18n;
