UUID := gitlab-pipeline-widget@gdtuka.github.io
VERSION := $(shell python3 -c "import json;print(json.load(open('src/metadata.json'))['version-name'])")
ZIP := dist/$(UUID).shell-extension.zip

.PHONY: build install enable uninstall clean check

build: $(ZIP)

$(ZIP): $(shell find src -type f)
	@mkdir -p dist
	glib-compile-schemas --strict --dry-run src/schemas
	gnome-extensions pack src --force --out-dir dist \
		--extra-source=lib --extra-source=icons
	@echo "Built $(ZIP) (v$(VERSION))"

install: build
	gnome-extensions install --force $(ZIP)
	@echo "Installed. On Wayland log out and back in, then: make enable"

enable:
	gnome-extensions enable $(UUID)

uninstall:
	-gnome-extensions disable $(UUID)
	gnome-extensions uninstall $(UUID)

check:
	@for f in src/extension.js src/prefs.js src/lib/*.js; do \
		cp $$f /tmp/gpw-check.mjs && node --check /tmp/gpw-check.mjs && echo "ok  $$f" || exit 1; \
	done
	glib-compile-schemas --strict --dry-run src/schemas

clean:
	rm -rf dist
