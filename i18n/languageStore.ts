import { LANGUAGES, type Lang } from './languages';

export const LANG_STORAGE_KEY = 'quatrivium.lang';
export const LANG_CHOSEN_KEY = 'quatrivium.langChosen';

export function isStoredLang(value: string | null | undefined): value is Lang {
  return Boolean(value && LANGUAGES.some((item) => item.code === value));
}

/** El idioma guardado en Ajustes gana al del teléfono. Un valor raro no se usa. */
export function resolveStoredLanguage(saved: string | null | undefined, device: Lang): Lang {
  return isStoredLang(saved) ? saved : device;
}
