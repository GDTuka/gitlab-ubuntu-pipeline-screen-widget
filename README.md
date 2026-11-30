# GitLab Pipeline Widget для Ubuntu (GNOME Shell)

Виджет на рабочий стол в стиле glassmorphism. Показывает идущие пайплайны GitLab
сразу из всех профилей `glab`, этапы обновляются с анимацией.

- **Несколько аккаунтов и инстансов.** Используются все хосты из `~/.config/glab-cli/config.yml`.
  Запросы идут через `glab api`, токены виджет не хранит и не читает.
- **Цепочка этапов в цветах GitLab.** Соединительная линия «доезжает» до следующего
  этапа слева направо, и только после этого загорается следующий кружок.
- **Карусель для длинных пайплайнов.** Если этапов больше заданного числа (по умолчанию 5),
  появляются стрелки, а идущий этап держится по центру. Прокрутка колесом мыши тоже работает.
- **Glass-эффект.** Обои под виджетом размыты, углы скруглены, стекло полупрозрачное.
  Эффектов затухания (fade) нет.
- **Глубокая кастомизация.** Есть 5 готовых тем (GitLab, GitLab Purple, Nord, Catppuccin, Neon).
  Отдельно настраиваются все цвета, плотность стекла и карточек, размытие, яркость, скругление,
  ширина и число видимых этапов.
- **Клик по карточке** открывает пайплайн в браузере. Виджет можно перетаскивать за шапку.

## Требования

- Ubuntu с GNOME Shell 51 (Wayland или X11)
- [`glab`](https://gitlab.com/gitlab-org/cli), авторизованный в нужных инстансах (`glab auth login --hostname ...`)

## Установка

### Из релиза

```bash
wget https://github.com/GDTuka/gitlab-ubuntu-pipeline-screen-widget/releases/latest/download/gitlab-pipeline-widget@gdtuka.github.io.shell-extension.zip
gnome-extensions install --force gitlab-pipeline-widget@gdtuka.github.io.shell-extension.zip
```

Выйдите из сессии и войдите снова (на Wayland без этого расширение не подхватится), затем:

```bash
gnome-extensions enable gitlab-pipeline-widget@gdtuka.github.io
```

### Из исходников

```bash
git clone https://github.com/GDTuka/gitlab-ubuntu-pipeline-screen-widget.git
cd gitlab-ubuntu-pipeline-screen-widget
make install   # собрать zip и установить
# перезайти в сессию
make enable
```

## Настройки

```bash
gnome-extensions prefs gitlab-pipeline-widget@gdtuka.github.io
```

Настройки также открываются кнопкой с шестерёнкой в шапке виджета.

| Раздел | Что настраивается |
|---|---|
| Внешний вид | Темы-пресеты, 3 цвета этапов, цвета ошибки, успеха и текста, оттенок и плотность стекла, размытие, яркость фона, скругление, ширина, число видимых этапов, анимации |
| Данные | Включение и выключение каждого профиля glab, «только мои пайплайны», сколько пайплайнов показывать, сколько минут держать завершённые, regex-фильтр проектов, интервалы обновления |
| Положение | Закрепление и сброс позиции |

## Как это работает

1. Раз в `discovery-interval` секунд для каждого профиля запрашиваются самые активные проекты
   (`projects?membership=true&order_by=last_activity_at`) и их свежие пайплайны.
2. Раз в `refresh-interval` секунд по идущим пайплайнам запрашиваются детали, jobs и bridges.
   Из них строятся этапы в порядке выполнения, прогресс этапа считается как доля завершённых jobs.
3. Виджет живёт в `window_group`: над обоями и иконками рабочего стола (DING), под окнами приложений.

## Разработка

```bash
make check     # синтаксис JS + валидация схемы
make build     # dist/*.shell-extension.zip
journalctl --user -f -o cat /usr/bin/gnome-shell | grep -i gitlab-pipeline   # логи
```

Релиз собирается GitHub Actions при пуше тега `v*`.

## Лицензия

MIT. GitLab и логотип GitLab являются товарными знаками GitLab Inc. и используются только
для обозначения сервиса.
