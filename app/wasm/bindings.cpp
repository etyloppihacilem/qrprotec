// Module WebAssembly du web « bureau » (web/bureau/label-render.js le charge) : label_api.hpp vu de JavaScript.
// Les polices DejaVu sont dans /fonts (--preload-file), les images des modeles dans /templates/images (le bureau
// les y ecrit avec FS.writeFile avant le rendu). Voir docs/technique/web-bureau-editeur.md.
#include "label_api.hpp"

#include "core/paths.hpp"

#include <emscripten/bind.h>
#include <emscripten/val.h>

namespace {

using emscripten::val;

// {ok, error, width, height, pixels: Uint8Array (copie, niveaux de gris, 0 = noir)}
val render(const std::string &text, const std::string &values_json, const std::string &title) {
  const qrprotec::label_api::Rendered rendered = qrprotec::label_api::render(text, values_json, title);
  val result = val::object();
  result.set("ok", rendered.ok);
  result.set("error", rendered.error);
  result.set("width", rendered.image.width);
  result.set("height", rendered.image.height);
  const val view = val(emscripten::typed_memory_view(rendered.image.pixels.size(), rendered.image.pixels.data()));
  result.set("pixels", val::global("Uint8Array").new_(view)); // copie : la memoire du rendu est liberee au retour
  return result;
}

void set_templates_dir(const std::string &directory) { qrprotec::set_templates_dir(directory); }

} // namespace

EMSCRIPTEN_BINDINGS(qrprotec_label_render) {
  emscripten::function("configure", &qrprotec::label_api::configure);
  emscripten::function("normalize", &qrprotec::label_api::normalize);
  emscripten::function("validate", &qrprotec::label_api::validate);
  emscripten::function("categories", &qrprotec::label_api::categories);
  emscripten::function("placeholders", &qrprotec::label_api::placeholders);
  emscripten::function("info", &qrprotec::label_api::info);
  emscripten::function("applyLabelType", &qrprotec::label_api::apply_label_type);
  emscripten::function("setDesignRotation", &qrprotec::label_api::set_design_rotation);
  emscripten::function("setCategory", &qrprotec::label_api::set_category);
  emscripten::function("newTemplate", &qrprotec::label_api::new_template);
  emscripten::function("labelTypeInfo", &qrprotec::label_api::label_type_info);
  emscripten::function("render", &render);
  emscripten::function("setTemplatesDir", &set_templates_dir);
}
