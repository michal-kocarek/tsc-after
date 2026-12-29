# Changelog

## [2.0.0](https://github.com/michal-kocarek/tsc-after/compare/v1.0.2...v2.0.0) (2026-12-29)

### ⚠ BREAKING CHANGES

* support stable TypeScript 7.1 ([#47](https://github.com/michal-kocarek/tsc-after/issues/47))

### Features

* add `--watch` feature ([#56](https://github.com/michal-kocarek/tsc-after/issues/56)) ([47adb4c](https://github.com/michal-kocarek/tsc-after/commit/47adb4cea10209c29f87885d6cab9ece01e6ce51))
* support copying directory contents with `--copy` ([#45](https://github.com/michal-kocarek/tsc-after/issues/45)) ([094e793](https://github.com/michal-kocarek/tsc-after/commit/094e79354e9dfc02f05ffae262a4a065763383c0))
* support stable TypeScript 7.1 ([#47](https://github.com/michal-kocarek/tsc-after/issues/47)) ([62ea482](https://github.com/michal-kocarek/tsc-after/commit/62ea4820bba1e46e00b223b61e83dcd97f2dc87f))

### Bug Fixes

* refuse unsafe cleanup roots ([#65](https://github.com/michal-kocarek/tsc-after/issues/65)) ([005fa7c](https://github.com/michal-kocarek/tsc-after/commit/005fa7c00d46fe027bd0cff91e63813de9cb9ec4))

## [1.0.2](https://github.com/michal-kocarek/tsc-after/compare/v1.0.1...v1.0.2) (2026-12-17)

### Bug Fixes

* clarify dry run help text ([#25](https://github.com/michal-kocarek/tsc-after/issues/25)) ([862bece](https://github.com/michal-kocarek/tsc-after/commit/862bece45b3161872fa3416a58bd478d2b3e33cf))
* escape control characters in CLI output ([#37](https://github.com/michal-kocarek/tsc-after/issues/37)) ([120d6f3](https://github.com/michal-kocarek/tsc-after/commit/120d6f357fc4600e19478af2ab235653edf95319))

## [1.0.1](https://github.com/michal-kocarek/tsc-after/compare/v0.5.0...v1.0.1) (2026-11-22)

### ⚠ BREAKING CHANGES

* drop support for old TypeScript below 4.2 ([#18](https://github.com/michal-kocarek/tsc-after/issues/18))

### Features

* drop support for old TypeScript below 4.2 ([#18](https://github.com/michal-kocarek/tsc-after/issues/18)) ([a934c27](https://github.com/michal-kocarek/tsc-after/commit/a934c27860f8094a5c957fffc8da61d4789986fa))
* implement `--copy` for static asset copying ([#17](https://github.com/michal-kocarek/tsc-after/issues/17)) ([fad4ca5](https://github.com/michal-kocarek/tsc-after/commit/fad4ca5839ee1bf54449a80faf4ba87877faf240))

## [0.5.0](https://github.com/michal-kocarek/tsc-after/compare/v0.4.1...v0.5.0) (2026-11-22)

### Features

* preserve incremental build state during cleanup ([7c51c2b](https://github.com/michal-kocarek/tsc-after/commit/7c51c2b5e5d2be3468a75998b87136a64dffa7cf))

### Bug Fixes

* canonicalize cleanup test temp paths ([6ee16d7](https://github.com/michal-kocarek/tsc-after/commit/6ee16d7f50cfcea6a402b2096b5528b7c52ab796))
* compare paths using the native realpath ([424f341](https://github.com/michal-kocarek/tsc-after/commit/424f34184a4d55c52154b221c499d046ab2219fb))
* refuse a TypeScript version that cannot be parsed ([2f26e53](https://github.com/michal-kocarek/tsc-after/commit/2f26e53137624db41125aacbedbc8892cd82fd2d))

## [0.4.1](https://github.com/michal-kocarek/tsc-after/compare/v0.4.0...v0.4.1) (2026-11-22)

### Bug Fixes

* confine cleanup roots to the working directory ([08f99f9](https://github.com/michal-kocarek/tsc-after/commit/08f99f90b4c27163bde963c0c4499ed16ad2fcf3))
* fix build on Windows by handling line endings of bin script ([4559782](https://github.com/michal-kocarek/tsc-after/commit/4559782d02f1fdfe342e10b13a83845a00bafc83))
* handle Windows paths in config diagnostics ([3d8aefa](https://github.com/michal-kocarek/tsc-after/commit/3d8aefa84728e436f0e9d600a4967cb7d072af83))
* preserve expected outputs on Windows ([816fbb4](https://github.com/michal-kocarek/tsc-after/commit/816fbb49d97f8e123af846b0170cf2b1aead6db6))
* preserve TypeScript emitted outputs ([7dac5d3](https://github.com/michal-kocarek/tsc-after/commit/7dac5d3d76fa3fe544b5937a5f1fe3ac082df282))
* resolve cross-platform CI failures ([4ecb5e0](https://github.com/michal-kocarek/tsc-after/commit/4ecb5e01e3a8b3b7ebc89f3a8bd9614a716d53dc))

## [0.4.0](https://github.com/michal-kocarek/tsc-after/compare/v0.3.0...v0.4.0) (2026-11-21)

### Features

* clean outputs using program-aware project configuration ([26c301e](https://github.com/michal-kocarek/tsc-after/commit/26c301eb7be6c28e255b55cc1a6cb50e15d0d77c))
* expand TypeScript compatibility and streamline CI matrix ([3922f20](https://github.com/michal-kocarek/tsc-after/commit/3922f20217b56fb94e90d85468e56656f3dcc5aa))
* list planned removals and accurate summary in --dry output ([8a7e8ba](https://github.com/michal-kocarek/tsc-after/commit/8a7e8ba643517a1cff0751002f1efbb1f596682c)), closes [#8](https://github.com/michal-kocarek/tsc-after/issues/8)
* support TypeScript 7.1 with compiler adapters ([8898ee2](https://github.com/michal-kocarek/tsc-after/commit/8898ee2427e8982f423118121ec33f3473771608))

### Bug Fixes

* require rootDir for TypeScript 3.9 through 4.1 ([f18acde](https://github.com/michal-kocarek/tsc-after/commit/f18acde6b726d720674826f7485ce69fa406d0d3))
* synchronize shell lint dependencies in lockfile ([a87db44](https://github.com/michal-kocarek/tsc-after/commit/a87db4429e63e20567a1fb46d5f628e2d4c1f35e))

## [0.3.0](https://github.com/michal-kocarek/tsc-after/compare/v0.2.0...v0.3.0) (2026-11-21)

### ⚠ BREAKING CHANGES

* update command line options and syntax to resemble tsc options more closer

### Features

* argument --project accepts project directories as well like tsc ([2277813](https://github.com/michal-kocarek/tsc-after/commit/227781389e9c9a1ee983b3b79609b0e9f5164ba5))
* update command line options and syntax to resemble tsc options more closer ([3990ee5](https://github.com/michal-kocarek/tsc-after/commit/3990ee5d6a68b3f7c749c488dbf5ae23096039e2))

### Bug Fixes

* handle missing outDir without crashing ([c8d5147](https://github.com/michal-kocarek/tsc-after/commit/c8d51473c972a8bc9934650d73716785b533d9b8))
* prevent cleanup of source-containing outDir ([80dea32](https://github.com/michal-kocarek/tsc-after/commit/80dea32f97d958fe1d66ff05e5c84937a37c5d52))
* prevent cleanup through symbolic links ([699e512](https://github.com/michal-kocarek/tsc-after/commit/699e5125d49ceff1f00d2d53d15d5f06a657dced))

## 0.2.0 (2026-10-20)

### Features

* Add initial app implementation as quick'n'dirty PoC ([febdd8a](https://github.com/michal-kocarek/tsc-after/commit/febdd8af5437728f37bc6ce8dfe09769079adf0b))

### Bug Fixes

* Fix failure ([18ad764](https://github.com/michal-kocarek/tsc-after/commit/18ad7649b0b800701659b180395864515ae40743))
* Fix lint errors ([11e9ed5](https://github.com/michal-kocarek/tsc-after/commit/11e9ed5d3680b2006144d8b547622c14668f868d))
* Permissions for the contributors workflow ([1b886fe](https://github.com/michal-kocarek/tsc-after/commit/1b886fe3d5561b5f54fbfb3b4c69f53d71b12744))
* Permissions for the contributors workflow ([c56dc55](https://github.com/michal-kocarek/tsc-after/commit/c56dc556820924966e84c1b5dfcac75f9b9b3144))
* Typos in naming ([e8fa4f0](https://github.com/michal-kocarek/tsc-after/commit/e8fa4f023b85c1f4b6094068fc0ed86618ca7985))
