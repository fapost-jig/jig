// The registry of the stock profiles written in TypeScript: a profile's name to its module, `undefined` where there is none (a
// pure layer such as laravel, or a project's own profile, which runs as its `verify.sh` through the compatibility path of
// core/verify/profile-run.ts). The source ships no `verify.sh` for a profile that has a module.
//
// Porting a profile is one file, `profiles/<name>.ts`, and the two lines below that carry its name: the import and the entry. Every
// profile has a slot of its own in each of the two lists, set apart from the next by a comment line, so that parallel ports edit
// different lines and do not conflict. Keep the order and the comments.

import type { ProfileModule } from "../profile-run.ts";
// dart: port-profile-dart
import { dart } from "./dart.ts";
// dotnet: port-profile-dotnet
import { dotnet } from "./dotnet.ts";
// generic: port-profile-generic
import { generic } from "./generic.ts";
// go: port-profile-go
import { go } from "./go.ts";
// jvm: port-profile-jvm
import { jvm } from "./jvm.ts";
// laravel: port-profile-laravel
// node: port-profile-node
import { node } from "./node.ts";
// php: port-profile-php
import { php } from "./php.ts";
// python: port-profile-python
import { python } from "./python.ts";
// ruby: port-profile-ruby
import { ruby } from "./ruby.ts";
// rust: port-profile-rust
import { rust } from "./rust.ts";
// shell: port-profile-shell
import { shell } from "./shell.ts";
// swift: port-profile-swift
import { swift } from "./swift.ts";

const MODULES: Readonly<Record<string, ProfileModule | undefined>> = {
  // dart: port-profile-dart
  dart,
  // dotnet: port-profile-dotnet
  dotnet,
  // generic: port-profile-generic
  generic,
  // go: port-profile-go
  go,
  // jvm: port-profile-jvm
  jvm,
  // laravel: port-profile-laravel — a pure layer over php (an `extends` and a table row, no verify.sh): it never runs as a
  // profile of its own; `jig verify` runs php with laravel's rows on php's table, so the php module runs a Laravel project's checks.
  laravel: undefined,
  // node: port-profile-node
  node,
  // php: port-profile-php
  php,
  // python: port-profile-python
  python,
  // ruby: port-profile-ruby
  ruby,
  // rust: port-profile-rust
  rust,
  // shell: port-profile-shell
  shell,
  // swift: port-profile-swift
  swift,
};

/** The module of the stock profile `name`, or undefined when it is not ported (or is no stock profile at all). */
export function profileModules(name: string): ProfileModule | undefined {
  return Object.hasOwn(MODULES, name) ? MODULES[name] : undefined;
}
