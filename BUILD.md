# Сборка Jan Personal в GitHub Actions

Запускайте сценарии из ветки `personal`. Для одного выпуска используйте один и тот же коммит на обеих платформах. Перед сборкой проверьте, что `new_version` совпадает в [Windows](.github/workflows/personal.yml) и [macOS](.github/workflows/personal-macos.yml). Скрипт [stamp-version.sh](.github/scripts/stamp-version.sh) подставляет версию приложения во время сборки.

## Проверки и установщики

1. Дождитесь успешного [Preflight](.github/workflows/personal-preflight.yml) после обновления ветки. Запустите [Rust Tests](.github/workflows/personal-rust-tests.yml) вручную.
2. Для Windows x64 запустите **Jan Personal**. Выберите `cuda13-vulkan`, чтобы использовать готовый worker с поддержкой NVIDIA, Vulkan и CPU. Значение по умолчанию `vulkan` запускает отдельную сборку из исходников без CUDA.
3. Для Apple Silicon запустите **Jan Personal macOS (Apple Silicon)**. По умолчанию используется `macos-15`. Движок Metal собирается в том же задании. Отдельный архив Mac не требуется.
4. Скачайте установщик Windows или DMG и контрольные суммы из Artifacts успешного запуска. Не публикуйте артефакты с пометкой `UNVERIFIED`.

Перед выпуском проверьте обновление на копии профиля предыдущей версии. Откройте старый диалог, загрузите GGUF, проверьте генерацию, Stop, вызов инструмента и выгрузку модели. Для мультимодальной модели проверьте изображение с соответствующим mmproj. Сверьте фактический размер контекста после загрузки.

## Обновление llama.cpp

Версию, тег, номер сборки и SHA исходников задаёт [build.rs](src-tauri/plugins/tauri-plugin-llamacpp/build.rs). При смене версии согласуйте манифесты плагина, Cargo.lock и проверки в [engine/mod.rs](src-tauri/plugins/tauri-plugin-llamacpp/src/engine/mod.rs).

Для обновления архива Windows запустите [Engine Build](.github/workflows/engine-build.yml) с целью `windows`. Проверьте запуск worker и SHA-256 артефакта. Прикрепите исходный ZIP без перепаковки к техническому релизу `engine-<тег>`. Обновите адрес и SHA-256 в [шаблоне Windows](.github/workflows/template-tauri-build-windows-x64-external.yml). При обновлении только клиента архив можно использовать повторно.

Версия в настройках берётся из констант сборки. [Проверка worker](.github/scripts/check-worker-version.sh) сравнивает тег из `--version` с тегом в исходниках для скачанного Windows worker и для worker внутри приложения macOS.
