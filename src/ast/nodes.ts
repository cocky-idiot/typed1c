import type { Span } from "./span.js";

// ===== Type expressions (.tsl), §3 =====

export type TypeExpr =
  | NamedType
  | GenericType
  | StructType
  | FuncType
  | UnionType;

/** Тип функции в аннотации: `(А: Число, Б: Строка) => Булево`. */
export interface FuncType {
  kind: "FuncType";
  params: TypeExpr[];
  returnType: TypeExpr;
  span: Span;
}

export interface NamedType {
  kind: "NamedType";
  /** Qualified identifier, e.g. "Строка" or "СправочникСсылка.Номенклатура" */
  parts: string[];
  span: Span;
}

/** Массив<T>, Соответствие<K, V> */
export interface GenericType {
  kind: "GenericType";
  name: NamedType;
  args: TypeExpr[];
  span: Span;
}

/** Структура<{ Поле: Тип, Опц?: Тип }> */
export interface StructType {
  kind: "StructType";
  fields: StructFieldType[];
  span: Span;
}

export interface StructFieldType {
  name: string;
  optional: boolean;
  type: TypeExpr;
  span: Span;
}

/** A | B | C */
export interface UnionType {
  kind: "UnionType";
  members: TypeExpr[];
  span: Span;
}

/** Данные из ТаблицаЗначений<...> (MVP: schema is opaque, kept for future). */
export interface TableSchema {
  columns: StructFieldType[];
}

// ===== Declarations =====

export interface TypeAliasDecl {
  kind: "TypeAliasDecl";
  name: string;
  /**
   * Платформенное имя, к которому привязан псевдоним (декларации из
   * конфигурации): `СправочникСсылка.Номенклатура` и т.п.
   */
  maps?: string;
  /** Declared type parameters, e.g. `Тип Пары<A, B> = ...`. */
  typeParams: string[];
  type: TypeExpr;
  span: Span;
}

export interface Param {
  name: string;
  type: TypeExpr | null;
  /** When set, the parameter is a type variable (`П: Тип = <T>`). */
  typeParam?: string | null;
  /** 1C `Знач` parameter (passed by value). */
  byValue?: boolean;
  defaultValue: Expr | null;
  span: Span;
  /** Диапазон только имени (для hover по параметру). */
  nameSpan?: Span;
}

export interface FunctionDecl {
  kind: "FunctionDecl";
  name: string;
  /**
   * Стрелочная запись: `Функция Имя(p) => expr;`. Тело — единственный
   * `Возврат <expr>`. Захват в такой форме запрещён (TODO(lambdas)).
   */
  arrow?: boolean;
  /** Declared type parameters, e.g. `Функция Первый<T>(...)`. */
  typeParams: string[];
  params: Param[];
  returnType: TypeExpr | null;
  export: boolean;
  body: Statement[];
  span: Span;
}

export interface ProcedureDecl {
  kind: "ProcedureDecl";
  name: string;
  typeParams: string[];
  params: Param[];
  export: boolean;
  body: Statement[];
  span: Span;
}

/**
 * Привязка платформенного типа к объявленному псевдониму:
 * `#1c СправочникСсылка.Номенклатура = НоменклатураСсылка;`.
 */
export interface PlatformTypeMap {
  kind: "PlatformTypeMap";
  platformName: string;
  aliasName: string;
  span: Span;
}

/** Строка-директива препроцессора/свойство формы (`&НаСервере`, `&Документ.X`). */
export interface DirectiveItem {
  kind: "Directive";
  span: Span;
}

export type ModuleItem =
  | TypeAliasDecl
  | PlatformTypeMap
  | DirectiveItem
  | FunctionDecl
  | ProcedureDecl
  | Statement;

// ===== Statements =====

export type Statement =
  | NestedRoutine
  | LocalTypeAlias
  | VarDeclStatement      // Имя: Тип [= Expr];  (no init => not emitted)
  | AssignStatement       // LValue = Expr;
  | LegacyVarDecl         // Перем X, Y;
  | BreakStatement        // Прервать;
  | ContinueStatement     // Продолжить;
  | IfStatement
  | WhileStatement
  | ForStatement
  | ForEachStatement
  | ReturnStatement
  | TryStatement
  | CallStatement;

/**
 * Вложенная функция/процедура: `Функция Имя(…) … КонецФункции` внутри тела.
 * Компилятор выносит её на уровень модуля под именем
 * `<Внешняя>_<Вложенная>`; захват внешних переменных запрещён.
 */
export interface NestedRoutine {
  kind: "NestedRoutine";
  routine: FunctionDecl | ProcedureDecl;
  span: Span;
}

/** Локальный псевдоним типа внутри процедуры/функции: `Тип Имя<A,B> = ...;`. */
export interface LocalTypeAlias {
  kind: "LocalTypeAlias";
  name: string;
  typeParams: string[];
  type: TypeExpr;
  span: Span;
}

export interface VarDeclStatement {
  kind: "VarDeclStatement";
  name: string;
  type: TypeExpr | null;
  init: Expr | null;
  span: Span;
}

export interface AssignStatement {
  kind: "AssignStatement";
  target: LValue;
  value: Expr;
  span: Span;
}

export type LValue =
  | NameExpression
  | PropertyAccessExpression
  | IndexAccessExpression;

export interface LegacyVarDecl {
  kind: "LegacyVarDecl";
  names: string[];
  span: Span;
}

export interface BreakStatement {
  kind: "BreakStatement";
  span: Span;
}

export interface ContinueStatement {
  kind: "ContinueStatement";
  span: Span;
}

export interface IfStatement {
  kind: "IfStatement";
  branches: IfBranch[];
  elseBody: Statement[] | null;
  span: Span;
}

export interface IfBranch {
  condition: Expr;
  body: Statement[];
  span: Span;
}

export interface WhileStatement {
  kind: "WhileStatement";
  condition: Expr;
  body: Statement[];
  span: Span;
}

export interface ForStatement {
  kind: "ForStatement";
  variable: string;
  from: Expr;
  to: Expr;
  body: Statement[];
  span: Span;
}

export interface ForEachStatement {
  kind: "ForEachStatement";
  variable: string;
  collection: Expr;
  body: Statement[];
  span: Span;
}

export interface ReturnStatement {
  kind: "ReturnStatement";
  value: Expr | null;
  span: Span;
}

export interface TryStatement {
  kind: "TryStatement";
  tryBody: Statement[];
  catchBody: Statement[];
  span: Span;
}

export interface CallStatement {
  kind: "CallStatement";
  call: CallExpression;
  span: Span;
}

// ===== Expressions =====

export type Expr =
  | NumberLiteral
  | StringLiteral
  | DateLiteral
  | BooleanLiteral
  | UndefinedLiteral
  | NullLiteral
  | NameExpression
  | CallExpression
  | PropertyAccessExpression
  | IndexAccessExpression
  | NewExpression
  | UnaryExpression
  | BinaryExpression
  | TernaryExpression
  | NullishExpression
  | ArrowFunctionExpression;

export interface NumberLiteral {
  kind: "NumberLiteral";
  value: number;
  raw: string;
  span: Span;
}

export interface StringLiteral {
  kind: "StringLiteral";
  value: string;
  raw: string;
  span: Span;
}

export interface DateLiteral {
  kind: "DateLiteral";
  raw: string;
  span: Span;
}

export interface BooleanLiteral {
  kind: "BooleanLiteral";
  value: boolean;
  span: Span;
}

export interface UndefinedLiteral {
  kind: "UndefinedLiteral";
  span: Span;
}

export interface NullLiteral {
  kind: "NullLiteral";
  span: Span;
}

export interface NameExpression {
  kind: "NameExpression";
  name: string;
  span: Span;
}

/**
 * Безымянная стрелочная функция-значение: `(p: T) => expr`.
 * Работает только как аргумент `Отобразить/Отфильтровать/Свернуть`
 * (компилятор разворачивает вызов в цикл). TODO(lambdas): как значение повсюду.
 */
export interface ArrowFunctionExpression {
  kind: "ArrowFunctionExpression";
  params: Param[];
  returnType: TypeExpr | null;
  body: Expr;
  span: Span;
}

export interface CallExpression {
  kind: "CallExpression";
  callee: Expr;
  args: Expr[];
  span: Span;
}

export interface PropertyAccessExpression {
  kind: "PropertyAccessExpression";
  object: Expr;
  property: string;
  span: Span;
}

export interface IndexAccessExpression {
  kind: "IndexAccessExpression";
  object: Expr;
  index: Expr;
  span: Span;
}

export interface NewExpression {
  kind: "NewExpression";
  /** Qualified type name, e.g. "Массив", "Структура", "СправочникМенеджер.X" */
  typeName: string[];
  args: Expr[];
  span: Span;
}

export type UnaryOperator = "+" | "-" | "Не";

export interface UnaryExpression {
  kind: "UnaryExpression";
  operator: UnaryOperator;
  operand: Expr;
  span: Span;
}

export type BinaryOperator =
  | "+" | "-" | "*" | "/" | "%"
  | "=" | "<>" | "<" | "<=" | ">" | ">="
  | "И" | "Или";

export interface BinaryExpression {
  kind: "BinaryExpression";
  operator: BinaryOperator;
  left: Expr;
  right: Expr;
  span: Span;
}

/** 1C ternary: ?(Condition, Then, Else) */
export interface TernaryExpression {
  kind: "TernaryExpression";
  condition: Expr;
  thenExpr: Expr;
  elseExpr: Expr;
  span: Span;
}

/**
 * Оператор coalesce `.tsl`: `A ?? B` — значение `A`, если оно не
 * `Неопределено`, иначе `B`. Понижается в `?(A = Неопределено, B, A)`.
 */
export interface NullishExpression {
  kind: "NullishExpression";
  left: Expr;
  right: Expr;
  span: Span;
}

// ===== Module =====

export interface SourceFile {
  kind: "SourceFile";
  file: string;
  items: ModuleItem[];
  span: Span;
}
