# Typed BSL для VS Code

Расширение для `.tsl`: диагностика типов, сборка `.tsl → .bsl` в проект EDT
(модуль появляется в `src/`, как будто его написали руками).

## Установка (из исходников)

```bash
cd /home/user/projects/typed1c
npm run build                     # dist/src/cli/{lsp,build}.js
cd vscode/typed-bsl
npx @vscode/vsce package          # → typed-bsl-0.1.0.vsix
code --install-extension typed-bsl-0.1.0.vsix
```

`npx @vscode/vsce` — единственная зависимость для упаковки; для разработки
без упаковки можно скопировать каталог `vscode/typed-bsl` в
`~/.vscode/extensions/typed-bsl-0.1.0` и перезапустить редактор.

## Настройки

| Настройка | По умолчанию | Что делает |
|---|---|---|
| `typedBsl.decls` | `decls.tsl` | декларации (от корня проекта); можно указать путь к XML-выгрузке или проекту EDT — они сгенерируются |
| `typedBsl.compat` | `true` | мягкие проверки обычного 1С-кода |
| `typedBsl.strict` | `false` | строгий режим |

## Что умеет

- **Диагностика** в `.tsl`: подчёркивание `E3032` (нет реквизита), `E3000`
  (несовпадение типов), опечатки; декларации конфигурации подключаются.
- **Сборка при сохранении**: сохранили `src/tsl/…/Module.tsl` → рядом
  `src/…/Module.bsl` с маркером; файл без маркера не перезаписывается.
- **Команды** (палитра `Ctrl+Shift+P`):
  - `Typed BSL: собрать .tsl → .bsl`
  - `Typed BSL: проверить (без записи)`
  - `Typed BSL: захватить .bsl в .tsl`

## Структура проекта обработки

```
МояОбработка/
  tsl.json                       { "decls": ["decls.tsl"], "compat": true }
  decls.tsl                      tsl decls <выгрузка конфигурации>
  src/ExternalDataProcessors/МояОбработка/ObjectModule.bsl     ← сборка tsl
  src/tsl/ExternalDataProcessors/МояОбработка/ObjectModule.tsl ← исходник
```

Сборку в `.epf`/`.cfe` по-прежнему делает EDT из `src/`.
