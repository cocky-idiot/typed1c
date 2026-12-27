# Typed BSL для VS Code

Расширение для `.tsl`: диагностика типов, сборка `.tsl → .bsl` в проект EDT
(модуль появляется в `src/`, как будто его написали руками).

## Установка (из исходников)

```bash
cd /path/to/typed1c
npm ci                            # зависимости typed1c
npm run build                     # данные платформы из установленной 1С + dist/src/cli/
cd vscode/typed-bsl
npm install                       # vscode-languageclient и @vscode/vsce
npx @vscode/vsce package          # → typed-bsl-0.1.0.vsix
code --install-extension typed-bsl-0.1.0.vsix
```

Нужна установленная платформа 1С (из её синтакс-помощника генерируются методы
платформы; нестандартный путь — `TYPED1C_HBK=/путь npm run build`). Для
разработки без упаковки можно запустить отладку по F5 из каталога
`vscode/typed-bsl` (`.vscode/launch.json` — Extension Development Host).

Как работает LSP: расширение поднимает один `vscode.LanguageClient` (встроенный
LSP-клиент VS Code) на `tsl lsp` по stdio — диагностика, подсказки, hover,
переход к определению.

## Настройки

| Настройка | По умолчанию | Что делает |
|---|---|---|
| `typedBsl.decls` | `decls.tsl` | декларации (от корня проекта); можно указать путь к XML-выгрузке или проекту EDT — они сгенерируются |
| `typedBsl.compat` | `true` | мягкие проверки обычного 1С-кода |
| `typedBsl.strict` | `false` | строгий режим (ошибки вместо предупреждений) |
| `typedBsl.serve` | `true` | фоновый `tsl serve`: сборка `.tsl → .bsl` при сохранении и живое подключение к EDT |
| `typedBsl.cliRoot` | `""` | каталог пакета typed1c; пусто — автопоиск (настройка → рядом с расширением → `node_modules/typed1c` → `~/projects/typed1c`) |
| `typedBsl.lspInspect` | `""` | порт `--inspect` для LSP-сервера (пусто — без отладки, например `9230`) |

Изменение настроек `typedBsl.*` перезапускает LSP автоматически — `Reload Window` не нужен.

## Что умеет

- **Диагностика** в `.tsl`: подчёркивание `E3032` (нет реквизита), `E3000`
  (несовпадение типов), опечатки; декларации конфигурации подключаются.
- **Сборка при сохранении**: сохранили `src/tsl/…/Module.tsl` → рядом
  `src/…/Module.bsl` с маркером; файл без маркера не перезаписывается.
- **Команды** (палитра `Ctrl+Shift+P`):
  - `Typed BSL: собрать .tsl → .bsl`
  - `Typed BSL: проверить (без записи)`
  - `Typed BSL: захватить .bsl в .tsl`
  - `Typed BSL: перезапустить LSP` (после обновления `dist/` или `decls.tsl`)

## Структура проекта обработки

```
МояОбработка/
  tsl.json                       { "decls": ["decls.tsl"], "compat": true }
  decls.tsl                      tsl decls <выгрузка конфигурации>
  src/ExternalDataProcessors/МояОбработка/ObjectModule.bsl     ← сборка tsl
  src/tsl/ExternalDataProcessors/МояОбработка/ObjectModule.tsl ← исходник
```

Сборку в `.epf`/`.cfe` по-прежнему делает EDT из `src/`.
