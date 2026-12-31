// Apercu avant impression du bureau, vu de JavaScript (embind) : voir request_api.hpp. A cote de bindings.cpp
// (editeur d'etiquettes), dans le meme module.
#include "request_api.hpp"

#include <emscripten/bind.h>
#include <emscripten/val.h>

namespace {

using emscripten::val;

// {ok, error, notices: [texte], jobs: [{description, usage, model, group, sources, ok, error, width, height,
// pixels: Uint8Array (copie, niveaux de gris, 0 = noir)}]}
val request_preview(const std::string &request, const std::string &models, const std::string &context) {
  const qrprotec::request_api::Preview preview = qrprotec::request_api::request_preview(request, models, context);
  val result = val::object();
  result.set("ok", preview.ok);
  result.set("error", preview.error);
  val notices = val::array();
  for (const std::string &notice : preview.notices)
    notices.call< void >("push", notice);
  result.set("notices", notices);
  val jobs = val::array();
  for (const qrprotec::request_api::PreviewJob &job : preview.jobs) {
    val row = val::object();
    row.set("description", job.description);
    row.set("usage", job.usage);
    row.set("model", job.model);
    row.set("group", job.group);
    val sources = val::array();
    for (const int source : job.sources)
      sources.call< void >("push", source);
    row.set("sources", sources);
    row.set("ok", job.rendered.ok);
    row.set("error", job.rendered.error);
    row.set("width", job.rendered.image.width);
    row.set("height", job.rendered.image.height);
    const val view = val(emscripten::typed_memory_view(job.rendered.image.pixels.size(), job.rendered.image.pixels.data()));
    row.set("pixels", val::global("Uint8Array").new_(view)); // copie : la memoire du rendu est liberee au retour
    jobs.call< void >("push", row);
  }
  result.set("jobs", jobs);
  return result;
}

} // namespace

EMSCRIPTEN_BINDINGS(qrprotec_request_preview) {
  emscripten::function("requestUsages", &qrprotec::request_api::request_usages);
  emscripten::function("requestPreview", &request_preview);
}
