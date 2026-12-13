// Имена типов 1С (`СправочникСсылка.Склады`) для подписей hover: структуру
// такого типа подсказки собирают по декларациям, а показывать в редакторе
// нужно «как в конфигураторе».

const REF_PREFIXES = new Set([
  "справочникссылка",
  "документссылка",
  "планобменассылка",
  "планвидовхарактеристикссылка",
  "бизнеспроцессссылка",
  "задачассылка",
]);

/**
 * Имя типа метаданных по частям (`["СправочникСсылка", "Склады"]`) или
 * `null`, если это не ссылка на объект. Возвращает написание с точкой 1С.
 */
export function objRefMetaOf(parts: string[]): string | null {
  if (parts.length !== 2) return null;
  if (!REF_PREFIXES.has(parts[0]!.toLowerCase())) return null;
  return `${parts[0]}.${parts[1]}`;
}

/**
 * Имя типа 1С по ключу привязки (`справочникссылка.склады` →
 * `СправочникСсылка.Склады`): префикс — по таблице, объект — как в тексте
 * `#1c` (в декларациях имя объекта есть в исходном написании).
 */
export function displayMetaName(key: string, objectName: string): string {
  const dot = key.indexOf(".");
  const prefix = dot > 0 ? REF_DISPLAY.get(key.slice(0, dot)) : undefined;
  return prefix ? `${prefix}.${objectName}` : objectName;
}

const REF_DISPLAY = new Map<string, string>([
  ["справочникссылка", "СправочникСсылка"],
  ["документссылка", "ДокументСсылка"],
  ["планобменассылка", "ПланОбменаСсылка"],
  ["планвидовхарактеристикссылка", "ПланВидовХарактеристикСсылка"],
  ["бизнеспроцессссылка", "БизнесПроцессСсылка"],
  ["задачассылка", "ЗадачаСсылка"],
]);

/** Является ли имя `#1c`-привязки ссылкой на объект (`справочникссылка.x`). */
export function isObjectRefKey(key: string): boolean {
  const dot = key.indexOf(".");
  return dot > 0 && REF_PREFIXES.has(key.slice(0, dot));
}
