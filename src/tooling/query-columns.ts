// Типизация литералов запросов `"ВЫБРАТЬ …"` по декларациям метаданных —
// общий мост для CLI (`tsl check`/`build` с `--decls`) и LSP/playground.
//
// Модель метаданных строятся лениво (только если в модуле есть запрос) и один
// раз на набор деклараций: `parseQuery` для каждого литерала использует её.

import { buildMetadataModel } from "./query-model.js";
import { parseQuery } from "./query.js";
import type { ResultColumn } from "./query.js";

export type QueryColumnsFn = (text: string) => { columns: ResultColumn[] };

/**
 * Функция «текст запроса → колонки с типами» по текстам деклараций.
 * `undefined` — деклараций нет, типизация запросов недоступна.
 */
export function makeQueryColumns(decls: readonly string[]): QueryColumnsFn | undefined {
  if (decls.length === 0) return undefined;
  let model: ReturnType<typeof buildMetadataModel> | null = null;
  return (text: string) => {
    try {
      if (model === null) model = buildMetadataModel({ texts: [...decls] });
      return parseQuery(text, model);
    } catch {
      return { columns: [] };
    }
  };
}
