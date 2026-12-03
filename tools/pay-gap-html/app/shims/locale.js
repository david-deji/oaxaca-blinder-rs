// utils/locale.js without the browser storage: the language lives in memory for this page view.
import { ref } from "vue";

export const currentLocale = ref("fr");
let loadLocale = null;
export function registerLocaleLoader(fn) { loadLocale = fn; }
export async function setAppLocale(l) {
  if (loadLocale) await loadLocale(l);
  currentLocale.value = l;
}
export function intlLocale(code = currentLocale.value) {
  return String(code).toLowerCase().startsWith("fr") ? "fr-CA" : "en-CA";
}
