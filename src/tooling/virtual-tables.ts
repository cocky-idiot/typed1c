// Виртуальные таблицы регистров для запросов 1С.
//
// Для регистра метаданных строятся колонки его виртуальных таблиц:
//   1) Накопления (остатки):   X.Остатки, X.Обороты, X.ОстаткиИОбороты;
//   2) Накопления (обороты):   X.Обороты;
//   3) Сведений:               X.СрезПоследних (+ X.СрезПервых, если периодический).
// Физическая таблица регистра (X) тоже есть: Период, Регистратор, …, измерения, ресурсы.
//
// Состав колонок сверен с платформой на УТ:
// - `Остатки` НЕ содержит `Период`; `Обороты`/`ОстаткиИОбороты` — содержат;
// - в `Обороты` ресурс даёт `<Ресурс>Приход`, `<Ресурс>Расход`, `<Ресурс>Оборот`;
// - в `ОстаткиИОбороты` — ещё `<Ресурс>НачальныйОстаток`/`КонечныйОстаток`;
// - во всех — измерения, реквизиты и `Ссылка`.

import type { AttributeDecl, RegisterInfo } from "./generate.js";

export interface VirtualTable {
  /** Имя таблицы в запросе: `РегистрНакопления.X.Остатки`. */
  table: string;
  /** Колонки: имя → объявление (тип). */
  columns: AttributeDecl[];
}

const date: AttributeDecl = { name: "Период", type: { kind: "primitive", type: "Дата" }, tabularParts: [] };
const ref: AttributeDecl = { name: "Ссылка", type: { kind: "dynamic" }, tabularParts: [] };

function copy(list: AttributeDecl[]): AttributeDecl[] {
  return list.map((a) => ({ ...a, tabularParts: [] }));
}

function withSuffix(resources: AttributeDecl[], suffix: string): AttributeDecl[] {
  return resources.map((r) => ({ name: r.name + suffix, type: r.type, tabularParts: [] }));
}

/** Основная (физическая) таблица регистра. */
export function baseTableColumns(info: RegisterInfo): AttributeDecl[] {
  const common = [...copy(info.dimensions), ...copy(info.resources)];
  if (info.kind === "AccumulationRegisters") {
    return [
      date,
      { name: "Регистратор", type: { kind: "dynamic" }, tabularParts: [] },
      { name: "Активность", type: { kind: "primitive", type: "Булево" }, tabularParts: [] },
      { name: "НомерСтроки", type: { kind: "primitive", type: "Число" }, tabularParts: [] },
      // У регистра остатков — `Приход`/`Расход`, у оборотного — `ВидДвижения`.
      { name: "ВидДвижения", type: { kind: "dynamic" }, tabularParts: [] },
      ...common,
    ];
  }
  const out: AttributeDecl[] = [];
  if (info.periodicity) out.push(date);
  out.push({ name: "Регистратор", type: { kind: "dynamic" }, tabularParts: [] });
  out.push(...common);
  return out;
}

/**
 * Голое имя суммируемого ресурса в `Остатки`: платформа берёт имя без
 * «Сумма» в конце и добавляет «Остаток» («Сумма» → «СуммаОстаток»). Остальные
 * суммируемые (`Оплачивается`, `КОплате`, `СуммаРегл`) в `Остатки` не
 * выводятся, а в `Обороты` дают только `<Имя>Приход/Расход/Оборот`.
 * Проверено на платформе (`validate`).
 */
function balancedResourceName(r: AttributeDecl): string {
  if (r.balance === false) return r.name;
  return r.name.toLowerCase().endsWith("сумма") ? r.name + "Остаток" : r.name;
}

/** Виртуальные таблицы регистра (сверено с платформой). */
export function virtualTables(regKind: RegisterInfo["kind"], name: string, info: RegisterInfo): VirtualTable[] {
  const prefix = regKind === "AccumulationRegisters" ? "РегистрНакопления." : "РегистрСведений.";
  const table = prefix + name;
  const dims = copy(info.dimensions);
  // В «посуффиксных» колонках (Приход/Расход/Оборот/…Остаток) имя ресурса —
  // исходное (`СуммаПриход`); отдельно вычисляется голое имя для `Остатки`.
  const res = copy(info.resources);
  const rest = [...dims, ...res, ref];

  if (regKind === "AccumulationRegisters") {
    const out: VirtualTable[] = [];
    if (info.balance) {
      // Суммируемые ресурсы в `Остатки` есть только у видов «Сумма…»;
      // прочие суммируемые (в оборотах они `<Имя>Приход`) — нет.
      const остаткиRes = info.resources
        .filter((r) => r.balance === false || r.name.toLowerCase().endsWith("сумма"))
        .map((r) => ({ ...r, name: balancedResourceName(r) }));
      out.push({ table: `${table}.Остатки`, columns: [...copy(dims), ...остаткиRes, ref] });
    }
    out.push({
      table: `${table}.Обороты`,
      columns: [
        ...copy(dims),
        ...withSuffix(res, "Приход"),
        ...withSuffix(res, "Расход"),
        ...withSuffix(res, "Оборот"),
        date,
        ref,
      ],
    });
    if (info.balance) {
      out.push({
        table: `${table}.ОстаткиИОбороты`,
        columns: [
          ...copy(dims),
          ...withSuffix(res, "НачальныйОстаток"),
          ...withSuffix(res, "Приход"),
          ...withSuffix(res, "Расход"),
          ...withSuffix(res, "Оборот"),
          ...withSuffix(res, "КонечныйОстаток"),
          date,
          ref,
        ],
      });
    }
    return out;
  }

  const last = [{ table: `${table}.СрезПоследних`, columns: [...(info.periodicity ? [date] : []), ...rest] }];
  if (!info.periodicity) return last;
  return [
    ...last,
    { table: `${table}.СрезПервых`, columns: [date, ...rest] },
  ];
}
