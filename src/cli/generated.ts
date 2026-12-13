// Маркер производного `.bsl`: файл написан руками или сгенерирован из `.tsl`.
//
// Одна строка-комментарий в начале файла — признак для `tsl build`:
//  * есть маркер → файл тень, `tsl build` перезаписывает его;
//  * нет маркера  → файл пишется/редактируется руками, `tsl` его не трогает.

export const GENERATED_MARKER = "// Вывод tsl. Правьте .tsl, а не этот файл.";

/** Строка, которую ставит `tsl build` первой строкой `.bsl`. */
export function markGenerated(bsl: string): string {
  return GENERATED_MARKER + "\n" + bsl;
}

/** `true`, если `.bsl` — тень tsl (начинается с маркера). */
export function isGenerated(bsl: string): boolean {
  return bsl.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0]?.trim() === GENERATED_MARKER;
}

/** Снять маркер: исходник для захвата (`tsl adopt`). */
export function stripGenerated(bsl: string): string {
  const text = bsl.replace(/^\uFEFF/, "");
  return isGenerated(text) ? text.slice(text.indexOf("\n") + 1) : text;
}
