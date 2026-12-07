#include "../src/core/french.hpp"
#include "../src/core/hotspot_state.hpp"
#include "../src/core/placeholders.hpp"
#include "../src/core/template.hpp"
#include "../src/core/template_io.hpp"
#include "../src/core/update_check.hpp"
#include "../src/core/codes.hpp"
#include "../src/core/print_counter.hpp"
#include "../src/core/system.hpp"
#include "../src/core/verif_cache.hpp"
#include "../src/net/api_client.hpp"
#include "../src/net/front_config.hpp"
#include "../src/net/network_thread.hpp"
#include "../src/net/websocket.hpp"
#include "../src/net/websocket_link.hpp"
#include "../src/render/label_types.hpp"
#include "../src/render/raster.hpp"
#include "../src/render/pixel_font.hpp"

#include <cassert>
#include <chrono>
#include <cstdlib>
#include <thread>
#include <filesystem>
#include <cstdio>
#include <string>
#include <unordered_map>
#include <vector>

#ifndef _WIN32
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

int main()
{
    // polices des textes : police enregistree seulement si elle change, police pixel en points entiers
    {
        std::string error;
        qrprotec::TemplateDocument document;
        document.name = "Polices";
        qrprotec::TextElement sans{"font", 1.0f, 1.0f, 30.0f, 5.0f, 3.0f};
        qrprotec::TextElement mono = sans;
        mono.font = qrprotec::TextFont::Mono;
        qrprotec::TextElement pixel = sans;
        pixel.font = qrprotec::TextFont::Pixel;
        document.elements.push_back({"a", qrprotec::ElementKind::Text, sans});
        assert(qrprotec::serialize_template(document).find("\"font\": ") == std::string::npos);
        document.elements.push_back({"b", qrprotec::ElementKind::Text, mono});
        document.elements.push_back({"c", qrprotec::ElementKind::Text, pixel});
        assert(qrprotec::save_template(document, "/tmp/qrprotec-fonts.json", error));
        qrprotec::TemplateDocument back;
        assert(qrprotec::load_template(back, "/tmp/qrprotec-fonts.json", error));
        std::remove("/tmp/qrprotec-fonts.json");
        assert(back.elements.size() == 3);
        assert(std::get<qrprotec::TextElement>(back.elements[0].content).font == qrprotec::TextFont::Sans);
        assert(std::get<qrprotec::TextElement>(back.elements[1].content).font == qrprotec::TextFont::Mono);
        assert(std::get<qrprotec::TextElement>(back.elements[2].content).font == qrprotec::TextFont::Pixel);
        assert(std::get<qrprotec::TextElement>(back.elements[2].content).text == "font");
        assert(qrprotec::text_font_from_id("inconnue") == qrprotec::TextFont::Sans);

        // glyphes : tout l'ASCII imprimable et les accents du francais, dans leur grille
        for (char32_t c = 32; c < 127; ++c) assert(qrprotec::pixel_font_has(c));
        for (const char32_t c : std::u32string(U"àâäéèêëîïôöùûüÿçÀÂÄÉÈÊËÎÏÔÖÙÛÜŸÇœŒ°€«»□…"))
            assert(qrprotec::pixel_font_has(c));
        for (const char32_t c : std::u32string(U"éÉèçî")) {
            const qrprotec::PixelGlyph& glyph = qrprotec::pixel_glyph(c);
            assert(glyph.width >= 1 && glyph.width <= 5);
            assert(c == U'ç' ? glyph.rows[6] != 0 : glyph.rows[0] != 0); // accent en ligne 0, cedille en 6
        }
        assert(!qrprotec::pixel_font_has(U'ж') && qrprotec::pixel_glyph(U'ж').rows == qrprotec::pixel_glyph(U'?').rows);
        // plus petite taille : 1 pixel par point a 8 px/mm, ligne de 8 px ; plus grand : multiples entiers
        assert(qrprotec::pixel_font_dot(0.5f, 8.0) == 1 && qrprotec::pixel_font_dot(0.875f, 8.0) == 1);
        assert(qrprotec::pixel_font_dot(1.75f, 8.0) == 2 && qrprotec::pixel_font_dot(3.0f, 8.0) == 3);

        // rendu : « E » a 1 px par point = exactement son dessin de 3 x 5, sans lissage
        qrprotec::TemplateDocument tiny;
        tiny.media.width_mm = 2.0;
        tiny.media.height_mm = 1.0;
        tiny.media.pixels_per_mm = 8.0;
        qrprotec::TextElement letter{"E", 0.0f, 0.0f, 2.0f, 1.0f, 0.875f};
        letter.font = qrprotec::TextFont::Pixel;
        tiny.elements.push_back({"e", qrprotec::ElementKind::Text, letter});
        const qrprotec::RasterImage image = qrprotec::render_template(tiny);
        assert(image.width == 16 && image.height == 8);
        const qrprotec::PixelGlyph& e = qrprotec::pixel_glyph(U'E');
        int black = 0;
        for (int y = 0; y < image.height; ++y)
            for (int x = 0; x < image.width; ++x) {
                const bool expected = x < e.width && y < qrprotec::kPixelFontRows && e.dot(x, y);
                assert((image.at(x, y) == 0) == expected);
                black += image.at(x, y) == 0;
            }
        assert(black == 10); // ###/#../##./#../###
        // deux lignes de texte a 1 px par point : 16 px de haut
        tiny.media.height_mm = 2.0;
        std::get<qrprotec::TextElement>(tiny.elements[0].content).text = "E\nE";
        std::get<qrprotec::TextElement>(tiny.elements[0].content).height_mm = 2.0f;
        const qrprotec::RasterImage two = qrprotec::render_template(tiny);
        for (int y = 0; y < 8; ++y)
            for (int x = 0; x < 3; ++x) assert(two.at(x, y) == two.at(x, y + 8));
        // chasse fixe : « iii » et « MMM » de meme largeur
        qrprotec::TemplateDocument fixed;
        fixed.media.width_mm = 30.0;
        fixed.media.height_mm = 10.0;
        qrprotec::TextElement narrow{"iii", 0.0f, 0.0f, 30.0f, 5.0f, 3.0f};
        narrow.font = qrprotec::TextFont::Mono;
        qrprotec::TextElement wide = narrow;
        wide.text = "MMM";
        wide.y_mm = 5.0f;
        fixed.elements.push_back({"n", qrprotec::ElementKind::Text, narrow});
        fixed.elements.push_back({"w", qrprotec::ElementKind::Text, wide});
        const qrprotec::RasterImage both = qrprotec::render_template(fixed);
        const auto right_edge = [&](int top, int bottom) {
            int edge = -1;
            for (int y = top; y < bottom; ++y)
                for (int x = 0; x < both.width; ++x)
                    if (both.at(x, y) == 0) edge = std::max(edge, x);
            return edge;
        };
        const int narrow_edge = right_edge(0, 40);
        const int wide_edge = right_edge(40, 80);
        assert(narrow_edge > 0 && wide_edge > 0);
        // dernier i centre dans sa case, dernier M la remplit : la difference reste sous une demi-case (~7 px)
        assert(wide_edge - narrow_edge < 8);
    }
    // wifi de secours de la borne : fichier d'etat de qrprotec-hotspot et QR code « rejoindre ce wifi »
    {
        const qrprotec::HotspotState state = qrprotec::parse_hotspot_state(
            "SSID=QRprotec\nPASSWORD=ab3k=x9\r\nADDRESS=10.42.0.1\nDOMAIN=inventaire.example.org\nIFACE=wlp2s0\nSINCE=1795000000\n");
        assert(state.active);
        assert(state.ssid == "QRprotec" && state.password == "ab3k=x9"); // '=' garde dans la valeur, \r retire
        assert(state.address == "10.42.0.1" && state.domain == "inventaire.example.org" && state.iface == "wlp2s0");
        assert(state.since == 1795000000LL);
        assert(!qrprotec::parse_hotspot_state("").active);
        assert(!qrprotec::parse_hotspot_state("SSID=QRprotec\n").active); // sans mot de passe : pas en marche
        assert(qrprotec::wifi_qr_payload("QRprotec", "abcdefgh") == "WIFI:T:WPA;S:QRprotec;P:abcdefgh;;");
        assert(qrprotec::wifi_qr_payload("Pro;tec", "a:b,c\\d\"") == "WIFI:T:WPA;S:Pro\\;tec;P:a\\:b\\,c\\\\d\\\";;");
    }

    // formulaire : un champ numerique laisse a sa valeur par defaut est quand meme envoye (ruban ajoute avec
    // 74 m par rouleau sans toucher au champ : le serveur recevait length_m: null, « nombre attendu »)
    {
        qrprotec::Json form = qrprotec::Json::object();
        form["kind"] = "ribbon";
        (void)form["length_m"].num(74.0); // piege : la lecture non const cree la cle a null
        assert(form.contains("length_m") && form["length_m"].is_null());
        assert(qrprotec::form_number(form, "length_m", 74.0) == 74.0);
        assert(form.dump().find("\"length_m\":74") != std::string::npos);
        form["per_box"] = 25;
        assert(qrprotec::form_number(form, "per_box", 1.0) == 25.0); // valeur saisie gardee
        assert(form["per_box"].integer() == 25);
    }

    // mise a jour automatique (macOS) : versions et derniere release GitHub
    {
        using qrprotec::compare_versions;
        assert(compare_versions("1.2.10", "1.2.9") > 0);
        assert(compare_versions("v1.2.4", "1.2.4") == 0);
        assert(compare_versions("1.2", "1.2.0") == 0);
        assert(compare_versions("1.3.0", "1.10.0") < 0);
        assert(compare_versions("2.0.0", "1.99.99") > 0);
        assert(qrprotec::is_release_version("1.2.4"));
        assert(!qrprotec::is_release_version("0.0.0"));
        assert(!qrprotec::is_release_version(""));
        assert(!qrprotec::is_release_version("1.2.0^3.gabc1234"));
        assert(!qrprotec::is_release_version("1..2"));

        const std::string dmg_sha = "6cf464d7cb9c006ebbe0c9fecb90fb67b209ca45175e8bd4d21bd53ab88d2b8d";
        const std::string release = R"({"tag_name": "v1.2.5", "draft": false, "prerelease": false, "assets": [
          {"name": "QRProtec-front.flatpak", "size": 4171072, "digest": "sha256:9d5434a46dbb5cb442af72e058adc0647559fb47314c758202f862b38374e0d4",
           "browser_download_url": "https://github.com/etyloppihacilem/qrprotec/releases/download/v1.2.5/QRProtec-front.flatpak"},
          {"name": "QRProtec-macos-arm64.dmg", "size": 8094954, "digest": "sha256:)" + dmg_sha + R"(",
           "browser_download_url": "https://github.com/etyloppihacilem/qrprotec/releases/download/v1.2.5/QRProtec-macos-arm64.dmg"}]})";
        qrprotec::ReleaseAsset asset;
        std::string            error;
        assert(qrprotec::parse_latest_release(release, "QRProtec-macos-arm64.dmg", asset, error));
        assert(asset.version == "1.2.5");
        assert(asset.sha256 == dmg_sha);
        assert(asset.size == 8094954);
        assert(asset.url.find("/v1.2.5/QRProtec-macos-arm64.dmg") != std::string::npos);
        assert(!qrprotec::parse_latest_release(release, "QRProtec-macos-x86_64.dmg", asset, error));
        assert(error.find("Pas de QRProtec-macos-x86_64.dmg") == 0);
        // sans empreinte : refuse (rien ne garantirait le fichier telecharge)
        std::string no_digest = release;
        no_digest.replace(no_digest.find("sha256:" + dmg_sha), 7 + 64, "");
        assert(!qrprotec::parse_latest_release(no_digest, "QRProtec-macos-arm64.dmg", asset, error));
        std::string pre = release;
        pre.replace(pre.find("\"prerelease\": false"), 19, "\"prerelease\": true");
        assert(!qrprotec::parse_latest_release(pre, "QRProtec-macos-arm64.dmg", asset, error));
        std::string http = release;
        http.replace(http.rfind("https://github.com"), 8, "http://");
        assert(!qrprotec::parse_latest_release(http, "QRProtec-macos-arm64.dmg", asset, error));
        assert(!qrprotec::parse_latest_release("<html>", "QRProtec-macos-arm64.dmg", asset, error));
        assert(qrprotec::sha256_hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    // fichier de configuration d'un front distant, chiffre par database/inventory/front_config.py
    {
        const std::string file = R"({
 "qrprotec": "front-config",
 "version": 1,
 "kdf": "PBKDF2-HMAC-SHA256",
 "iterations": 100000,
 "salt": "FiFOd3apTkjCMYBwpdgVSg==",
 "cipher": "AES-256-GCM",
 "nonce": "2zGZ7aB7Bcnv2mtv",
 "data": "y3FAgYfyg0hES03m34oc10NwiDCcP0LtW5iRhVpq8VdFuYd3qBKrEJ/Q27A3235w/mDbcdyFtpdIWokwuf7GU2DtAJcoSSxLnrIUGBnuIHPsdd526n0SfpRiy8s6AaIjHZF5LGrDxvekKjH4KSYCC+NT4u2qOtrLWPAMmMMg6G736iZcrVKI/p+EzAfDLOV1QiXibkemQLFCpSdMySvdF9Yg9vDwxoFSj0wxZ+CnLPGYz7hhZvzqzM5+iMkWqR472rJHzN00ihqW5hcIbzZbSg=="
})";
        qrprotec::FrontConfig config;
        std::string           error;
        assert(qrprotec::decrypt_front_config(file, "secret-antenne", config, error));
        assert(config.name == "accueil");
        assert(config.api_url == "https://inv.example.org");
        assert(config.api_key == "qrpf_test");
        assert(config.api_ca_pem == "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n");
        assert(config.created == "2026-11-07T13:00:00+01:00");
        assert(!qrprotec::decrypt_front_config(file, "mauvais", config, error));
        assert(error.find("Mot de passe incorrect") != std::string::npos);
        assert(config.api_key == "qrpf_test"); // inchange en cas d'echec
        std::string tampered = file;
        tampered.replace(tampered.find("100000"), 6, "100001");
        assert(!qrprotec::decrypt_front_config(tampered, "secret-antenne", config, error));
        tampered = file;
        tampered.replace(tampered.find("\"data\": \"y3"), 11, "\"data\": \"z3");
        assert(!qrprotec::decrypt_front_config(tampered, "secret-antenne", config, error));
        tampered = file;
        tampered.replace(tampered.find("100000"), 6, "1000");  // trop peu d'iterations : refuse avant de deriver
        assert(!qrprotec::decrypt_front_config(tampered, "secret-antenne", config, error));
        assert(error == "Fichier de configuration invalide.");
        assert(!qrprotec::decrypt_front_config("api_url=https://x", "secret-antenne", config, error));
        assert(error.find("Ce n'est pas") == 0);
    }

    // messages des verifs : le nom des lots, avec « de » accorde
    assert(de_name("Trousse de secours") == "de Trousse de secours");
    assert(de_name("Armoire 1") == "d'Armoire 1");
    assert(de_name("Étagère") == "d'Étagère");
    assert(de_name("Le sac O2") == "du sac O2");
    assert(de_names({"Sac de soin", "Sac O2"}) == "de Sac de soin ou de Sac O2");
    assert(de_names({"A1", "B", "C"}) == "d'A1, de B ou de C");

    qrprotec::TemplateDocument document;
    assert(document.media.width_pixels() == 320);
    assert(document.media.height_pixels() == 240);
    document.media.orientation = qrprotec::Orientation::Portrait;
    assert(document.media.width_pixels() == 240);
    assert(document.media.height_pixels() == 320);

    document.parameters["name"] = "test";
    assert(qrprotec::resolve_parameters("Hello {{name}}", document.parameters) == "Hello test");
    // Prefixe / suffixe imprimes seulement si la valeur n'est pas vide
    {
        std::unordered_map<std::string, std::string> values{{"peremption", "31/12/2027"}, {"vide", ""}};
        assert(qrprotec::resolve_parameters("{[Exp. ]{peremption}}", values) == "Exp. 31/12/2027");
        assert(qrprotec::resolve_parameters("{[Exp. ]{vide}}", values) == "");
        assert(qrprotec::resolve_parameters("A{{peremption}[ inclus]}B", values) == "A31/12/2027 inclusB");
        assert(qrprotec::resolve_parameters("A{{vide}[ inclus]}B", values) == "AB");
        assert(qrprotec::resolve_parameters("{[(]{peremption}[)]}", values) == "(31/12/2027)");
        assert(qrprotec::resolve_parameters("{[(]{vide}[)]}", values) == "");
        assert(qrprotec::resolve_parameters("{{vide}}x", values) == "x");
        assert(qrprotec::resolve_parameters("{[Exp. ]{inconnu}}", values) == "{[Exp. ]{inconnu}}");
        assert(qrprotec::resolve_parameters("{{{peremption}}}", values) == "{31/12/2027}");
        assert(qrprotec::resolve_parameters("{a} [b] {[c]", values) == "{a} [b] {[c]");
        // ![remplacement] imprime seul quand la valeur est vide, apres le suffixe ou dans les accolades du nom
        assert(qrprotec::resolve_parameters("{{vide}![Non périssable]}", values) == "Non périssable");
        assert(qrprotec::resolve_parameters("{{peremption}![Non périssable]}", values) == "31/12/2027");
        assert(qrprotec::resolve_parameters("{[Exp. ]{vide}[ !]![-]}", values) == "-");
        assert(qrprotec::resolve_parameters("{[Exp. ]{peremption}[ !]![-]}", values) == "Exp. 31/12/2027 !");
        assert(qrprotec::resolve_parameters("{{vide[ inclus]![aucune]}}", values) == "aucune");
        assert(qrprotec::resolve_parameters("{{peremption[ inclus]![aucune]}}", values) == "31/12/2027 inclus");
        assert(qrprotec::resolve_parameters("{{vide![]}}x", values) == "x");
        assert(qrprotec::resolve_parameters("{{vide}!}", values) == "{{vide}!}");
        assert(qrprotec::resolve_parameters("{{vide[a]}[b]}", values) == "{{vide[a]}[b]}");
        assert(qrprotec::resolve_parameters("Attention ! {{peremption}}!", values) == "Attention ! 31/12/2027!");
        // genre d'un rangement : {{rangement}}, {{Rangement}}, {{RANGEMENT}} (labels.cpp)
        assert(qrprotec::utf8_upper("pièce œuf ça") == "PIÈCE ŒUF ÇA");
        assert(qrprotec::utf8_capitalize("étagère") == "Étagère");
        assert(qrprotec::utf8_capitalize("armoire") == "Armoire");
        assert(qrprotec::utf8_capitalize("").empty());
        values["rangement"] = "pièce";
        assert(qrprotec::resolve_parameters("{{rangement}} du stock", values) == "pièce du stock");
        values["peremption"] = "{{vide}}"; // une valeur n'est jamais re-substituee
        assert(qrprotec::resolve_parameters("{{peremption}}", values) == "{{vide}}");
        qrprotec::TemplateDocument conditional;
        conditional.elements.push_back({"t", qrprotec::ElementKind::Text,
                                        qrprotec::TextElement{"{[Exp. ]{peremption}} {{lot}[ :]} {{autre![-]}}", 2.0f, 2.0f, 36.0f, 8.0f, 3.0f}});
        assert((qrprotec::find_placeholders(conditional) == std::vector<std::string>{"autre", "lot", "peremption"}));
    }
    document.media.orientation = qrprotec::Orientation::Portrait;
    assert(document.media.width_pixels() == 240);
    assert(document.media.height_pixels() == 320);
    document.elements.push_back({"label", qrprotec::ElementKind::Text,
                                 qrprotec::TextElement{"{{name}}", 2.0f, 2.0f, 36.0f, 8.0f, 3.0f}});
    const qrprotec::RasterImage image = qrprotec::render_template(document);
    assert(image.width == 240);
    assert(image.height == 320);
    bool has_ink = false;
    for (const std::uint8_t pixel : image.pixels)
        has_ink = has_ink || pixel < 255;
    assert(has_ink);
    std::string error;
    assert(qrprotec::write_png(image, "/tmp/qrprotec-test.png", error));
    std::remove("/tmp/qrprotec-test.png");
    // etiquette envoyee au poste par un autre ordinateur : 1 bit par pixel, aller-retour sans perte
    {
        qrprotec::RasterImage line{10, 1, std::vector<std::uint8_t>(10, 255)};
        line.pixels[0] = 0;
        line.pixels[9] = 100; // gris fonce : noir
        assert(qrprotec::encode_raster_bits(line) == "gEA="); // 0x80 0x40, meme format que label_prints.py
        qrprotec::RasterImage back;
        assert(qrprotec::decode_raster_bits("gEA=", 10, 1, back));
        assert(back.pixels[0] == 0 && back.pixels[9] == 0 && back.pixels[1] == 255);
        assert(!qrprotec::decode_raster_bits("gA==", 10, 1, back)); // trop court
        qrprotec::RasterImage again;
        assert(qrprotec::decode_raster_bits(qrprotec::encode_raster_bits(image), image.width, image.height, again));
        for (std::size_t index = 0; index < image.pixels.size(); ++index)
            assert((again.pixels[index] == 0) == (image.pixels[index] < 128));
    }
    assert(qrprotec::save_template(document, "/tmp/qrprotec-template.json", error));
    qrprotec::TemplateDocument loaded;
    assert(qrprotec::load_template(loaded, "/tmp/qrprotec-template.json", error));
    assert(loaded.parameters["name"] == "test");
    assert(loaded.elements.size() == 1);
    assert(qrprotec::find_placeholders(document).size() == 1);
    std::remove("/tmp/qrprotec-template.json");
    {
        // crochets dans une chaine ("{[Exp. ]{peremption}}") : le tableau des elements
        // ne s'arretait plus au bon ']' et la relecture perdait tout apres le 2e element
        std::FILE* file = std::fopen("/tmp/qrprotec-template-crochets.json", "w");
        assert(file != nullptr);
        std::fputs(R"({
  "version": 2,
  "name": "Item - tâches",
  "category": "task_item",
  "media": {"width_mm": 40, "height_mm": 30, "pixels_per_mm": 8, "orientation": "landscape"},
  "parameters": {"peremption": "28/12/2026", "tasks": "□ Voyant vert [ok]\n□ Électrodes", "type_name": "DAE"},
  "elements": [
    {"id": "qr", "kind": "qr", "payload": "{{task_url}}", "x_mm": 1, "y_mm": 1, "size_mm": 15.5, "ecc": 0, "quiet_zone": 1},
    {"id": "type", "kind": "text", "text": "{{type_name}}", "x_mm": 16.5, "y_mm": 5, "width_mm": 22.5, "height_mm": 8.5, "font_size_mm": 2.6, "bold": 1, "align": "left"},
    {"id": "exp", "kind": "text", "text": "{[Exp. ]{peremption}}", "x_mm": 16.5, "y_mm": 13.5, "width_mm": 22.5, "height_mm": 3, "font_size_mm": 2.2, "bold": 0, "align": "left"},
    {"id": "tasks", "kind": "text", "text": "{{tasks}[ \"]\" ]}", "x_mm": 1, "y_mm": 19, "width_mm": 38, "height_mm": 10, "font_size_mm": 2, "bold": 0, "align": "left"},
    {"id": "image", "kind": "image", "path": "images/protection-civile.png", "x_mm": 31, "y_mm": 0.5, "width_mm": 8, "height_mm": 4.5, "dither": 1, "threshold": 128}
  ]
}
)", file);
        std::fclose(file);
        qrprotec::TemplateDocument brackets;
        assert(qrprotec::load_template(brackets, "/tmp/qrprotec-template-crochets.json", error));
        assert(brackets.elements.size() == 5);
        assert(brackets.elements[2].id == "exp");
        assert(std::get<qrprotec::TextElement>(brackets.elements[2].content).text == "{[Exp. ]{peremption}}");
        assert(std::get<qrprotec::TextElement>(brackets.elements[3].content).text == "{{tasks}[ \"]\" ]}");
        assert(brackets.elements[4].kind == qrprotec::ElementKind::Image);
        // et l'aller-retour par save_template garde tout
        assert(qrprotec::save_template(brackets, "/tmp/qrprotec-template-crochets.json", error));
        qrprotec::TemplateDocument reloaded;
        assert(qrprotec::load_template(reloaded, "/tmp/qrprotec-template-crochets.json", error));
        assert(reloaded.elements.size() == 5);
        std::remove("/tmp/qrprotec-template-crochets.json");
    }

    // valeur d'apercu de {{tasks}} : saisie ligne par ligne, carre ajoute devant chaque ligne
    assert(qrprotec::tasks_value("Voyant vert\nÉlectrodes") == "□ Voyant vert\n□ Électrodes");
    assert(qrprotec::tasks_value("Voyant vert\n") == "□ Voyant vert\n"); // Entree : pas de carre seul
    assert(qrprotec::tasks_value("□ deja\n□sans espace") == "□ deja\n□sans espace");
    assert(qrprotec::task_lines("□ Voyant vert\n□ Électrodes") == "Voyant vert\nÉlectrodes");
    assert(qrprotec::task_lines("□sans espace\nlibre") == "sans espace\nlibre");
    assert(qrprotec::tasks_value(qrprotec::task_lines("□ a\n\n□ b")) == "□ a\n\n□ b");

    // Rotation par quart de tour : le meme code-barres couche est la transposee tournee du code a plat, pose au
    // coin haut-gauche de sa zone ; la rotation survit a l'enregistrement
    {
        qrprotec::TemplateDocument flat;
        flat.media.width_mm = 40.0;
        flat.media.height_mm = 40.0;
        flat.elements.push_back({"code", qrprotec::ElementKind::Barcode,
                                 qrprotec::BarcodeElement{"ABC123", 5.0f, 10.0f, 30.0f, 10.0f, 2}});
        qrprotec::TemplateDocument turned = flat;
        turned.elements[0].rotation = 90;
        const qrprotec::RasterImage a = qrprotec::render_template(flat);
        const qrprotec::RasterImage b = qrprotec::render_template(turned);
        const int w = 30 * 8, h = 10 * 8, left = 5 * 8, top = 10 * 8;
        for (int y = 0; y < h; ++y)
            for (int x = 0; x < w; ++x)
                assert(a.at(left + x, top + y) == b.at(left + h - 1 - y, top + x));
        assert(qrprotec::validate(turned).empty()); // couche : 10 x 30 mm, tient dans l'etiquette
        turned.elements[0].rotation = -90;
        assert(qrprotec::normalize_rotation(turned.elements[0].rotation) == 270);
        assert(qrprotec::save_template(turned, "/tmp/qrprotec-rotation.json", error));
        qrprotec::TemplateDocument reloaded;
        assert(qrprotec::load_template(reloaded, "/tmp/qrprotec-rotation.json", error));
        assert(reloaded.elements.size() == 1 && reloaded.elements[0].rotation == 270);
        std::remove("/tmp/qrprotec-rotation.json");
        // sans rotation, rien n'est ecrit : les modeles existants restent identiques
        assert(qrprotec::serialize_template(flat).find("rotation") == std::string::npos);
    }

    // Types d'etiquettes : enregistres dans le modele, format du modele, orientation d'impression imposee
    {
        qrprotec::TemplateDocument document;
        document.name = "PET";
        document.elements.push_back({"t", qrprotec::ElementKind::Text, qrprotec::TextElement{"A", 1.0f, 1.0f, 10.0f, 5.0f, 3.0f}});
        // sans type, rien n'est ecrit : les modeles existants restent identiques
        assert(qrprotec::serialize_template(document).find("label_type") == std::string::npos);
        qrprotec::LabelType type;
        type.name = "PET \"40x30\"";
        type.width_mm = 30.0;
        type.height_mm = 40.0;
        type.rotation = 270;
        type.support = qrprotec::LabelSupport::Transfer;
        assert(type.design_width_mm() == 40.0 && type.design_height_mm() == 30.0);
        document.label_type = type;
        qrprotec::apply_label_type(document.media, type);
        assert(document.media.oriented_width_mm() == 40.0 && document.media.oriented_height_mm() == 30.0);
        assert(qrprotec::save_template(document, "/tmp/qrprotec-label-type.json", error));
        qrprotec::TemplateDocument reloaded;
        assert(qrprotec::load_template(reloaded, "/tmp/qrprotec-label-type.json", error));
        std::remove("/tmp/qrprotec-label-type.json");
        assert(reloaded.name == "PET" && reloaded.label_type && *reloaded.label_type == type);
        assert(reloaded.media.width_mm == 40.0 && reloaded.media.height_mm == 30.0); // format, pas le type
        // marge par defaut non ecrite (modeles fournis inchanges), autre marge ecrite et relue
        assert(qrprotec::serialize_template(document).find("margin_mm") == std::string::npos);
        {
            qrprotec::TemplateDocument wide = document;
            wide.label_type->margins = qrprotec::LabelMargins::all(1.5);
            qrprotec::TemplateDocument back;
            assert(qrprotec::save_template(wide, "/tmp/qrprotec-label-margin.json", error));
            assert(qrprotec::serialize_template(wide).find("margin_top_mm") == std::string::npos);
            assert(qrprotec::load_template(back, "/tmp/qrprotec-label-margin.json", error));
            std::remove("/tmp/qrprotec-label-margin.json");
            assert(back.label_type && back.label_type->margins == qrprotec::LabelMargins::all(1.5)
                   && *back.label_type == *wide.label_type);
            // une marge par cote : quatre cles, relues telles quelles
            qrprotec::TemplateDocument sides = document;
            sides.label_type->margins = {2.0, 0.5, 1.0, 1.5};
            const std::string text = qrprotec::serialize_template(sides);
            assert(text.find("\"margin_top_mm\": 2") != std::string::npos
                   && text.find("\"margin_right_mm\": 1.5") != std::string::npos);
            assert(qrprotec::save_template(sides, "/tmp/qrprotec-label-margin.json", error));
            assert(qrprotec::load_template(back, "/tmp/qrprotec-label-margin.json", error));
            std::remove("/tmp/qrprotec-label-margin.json");
            assert(back.label_type && *back.label_type == *sides.label_type);
            assert(back.label_type->summary().find("2/0.5/1/1.5 mm") != std::string::npos);
            // cotes du modele pour une etiquette imprimee d'un quart de tour horaire : haut du modele = droite
            const qrprotec::LabelMargins design = sides.label_type->margins.rotated_to_design(90);
            assert(design.top == 1.5 && design.bottom == 1.0 && design.left == 2.0 && design.right == 0.5);
            const qrprotec::LabelMargins back_turn = sides.label_type->margins.rotated_to_design(270);
            assert(back_turn.top == 1.0 && back_turn.bottom == 1.5 && back_turn.left == 0.5 && back_turn.right == 2.0);
        }
        assert(reloaded.elements.size() == 1);
        // liste des types : un par nom, triee
        qrprotec::TemplateDocument other = reloaded;
        other.label_type->name = "B direct";
        const std::vector<qrprotec::LabelType> types =
            qrprotec::collect_label_types({reloaded, other, reloaded, qrprotec::TemplateDocument{}});
        assert(types.size() == 2 && types[0].name == "B direct" && types[1].name == type.name);
        // impression : 40 x 30 tourne d'un quart de tour anti-horaire sur une etiquette 30 x 40
        const qrprotec::RasterImage image = qrprotec::render_template(reloaded);
        assert(image.width == 320 && image.height == 240);
        qrprotec::RasterImage out;
        qrprotec::MediaSettings media;
        assert(qrprotec::fit_to_label(image, qrprotec::physical_label_for(type, 8.0), out, media, error));
        assert(out.width == 240 && out.height == 320);
        for (int y = 0; y < image.height; ++y)
            for (int x = 0; x < image.width; ++x)
                assert(out.at(y, image.width - 1 - x) == image.at(x, y));
        // sens du modele : portrait sur le meme type (meme rouleau), le type ne change pas
        {
            assert(qrprotec::serialize_template(reloaded).find("design_rotation") == std::string::npos);
            qrprotec::TemplateDocument portrait = reloaded;
            portrait.design_rotation = 90;
            qrprotec::apply_label_type(portrait);
            assert(portrait.media.oriented_width_mm() == 30.0 && portrait.media.oriented_height_mm() == 40.0);
            assert(portrait.label_type && *portrait.label_type == type); // type intact
            const std::optional<qrprotec::LabelType> printed = qrprotec::printed_label_type(portrait);
            assert(printed && printed->name == type.name && printed->rotation == 0); // 270 + 90
            assert(qrprotec::save_template(portrait, "/tmp/qrprotec-design-rotation.json", error));
            qrprotec::TemplateDocument back;
            assert(qrprotec::load_template(back, "/tmp/qrprotec-design-rotation.json", error));
            std::remove("/tmp/qrprotec-design-rotation.json");
            assert(back.design_rotation == 90 && back.label_type && *back.label_type == type);
            assert(back.media.width_mm == 30.0 && back.media.height_mm == 40.0);
            assert(back.elements.size() == 1 && back.elements[0].rotation == 0); // pas pris pour un element
            // impression : 30 x 40 pose droit sur l'etiquette 30 x 40, meme sens de defilement
            const qrprotec::RasterImage tall = qrprotec::render_template(back);
            assert(tall.width == 240 && tall.height == 320);
            qrprotec::RasterImage tall_out;
            assert(qrprotec::fit_to_label(tall, qrprotec::physical_label_for(*qrprotec::printed_label_type(back), 8.0),
                                          tall_out, media, error));
            assert(tall_out.width == 240 && tall_out.height == 320);
            // marges vues sur le modele : celles de l'etiquette sans tour
            assert(qrprotec::printed_label_type(back)->design_margins() == type.effective_margins());
            // anti-horaire : 270 + 270 = 180, format portrait aussi
            back.design_rotation = 270;
            qrprotec::apply_label_type(back);
            assert(qrprotec::printed_label_type(back)->rotation == 180 && back.media.width_mm == 30.0);
            // sans type, le sens du modele ne fait rien
            qrprotec::TemplateDocument free_format;
            free_format.design_rotation = 90;
            assert(!qrprotec::printed_label_type(free_format));
        }
        // modele plus grand que son type : refuse
        type.width_mm = 20.0;
        assert(!qrprotec::fit_to_label(image, qrprotec::physical_label_for(type, 8.0), out, media, error));
        // modele sans type : type construit d'apres les etiquettes reglees, meme orientation qu'avant
        qrprotec::PhysicalLabel roll; // 40 x 30
        qrprotec::MediaSettings landscape;
        const qrprotec::LabelType straight = qrprotec::default_label_type(landscape, roll, qrprotec::LabelSupport::Direct);
        assert(straight.name == "40 x 30 mm" && straight.rotation == 0 && straight.width_mm == 40.0);
        qrprotec::MediaSettings portrait;
        portrait.orientation = qrprotec::Orientation::Portrait; // 30 x 40 : tourne d'un quart de tour
        roll.rotate_counterclockwise = true;
        const qrprotec::LabelType turned = qrprotec::default_label_type(portrait, roll, qrprotec::LabelSupport::Transfer);
        assert(turned.rotation == 270 && turned.support == qrprotec::LabelSupport::Transfer);
        assert(turned.name == "40 x 30 mm, quart de tour anti-horaire, ruban");
        roll.flip = true;
        assert(qrprotec::default_label_type(landscape, roll, qrprotec::LabelSupport::Direct).rotation == 180);
    }

    // WebSocket : base64 (cle de la poignee de main) et trames masquees / non masquees
    assert(qrprotec::base64_encode("") == "");
    assert(qrprotec::base64_encode("f") == "Zg==");
    assert(qrprotec::base64_encode("fo") == "Zm8=");
    assert(qrprotec::base64_encode("foo") == "Zm9v");
    const std::uint8_t mask[4] = {0x12, 0x34, 0x56, 0x78};
    for (const std::size_t length : {std::size_t(5), std::size_t(300), std::size_t(70000)}) {
        const std::string payload(length, 'a');
        const std::string encoded = qrprotec::ws_encode_frame(1, payload, mask);
        qrprotec::WebSocketFrame frame;
        assert(qrprotec::ws_decode_frame(encoded.substr(0, encoded.size() - 1), frame) == 0); // incomplete
        assert(qrprotec::ws_decode_frame(encoded, frame) == static_cast<long>(encoded.size()));
        assert(frame.final && frame.opcode == 1 && frame.payload == payload);
    }
    const std::string server_frame = std::string("\x81\x05", 2) + "hello"; // serveur : non masquee
    qrprotec::WebSocketFrame frame;
    assert(qrprotec::ws_decode_frame(server_frame + "rest", frame) == 7 && frame.payload == "hello");
    // cache de vérif (inventory/verif_cache.py) : seaux complets puis seulement les seaux changes
    {
        qrprotec::VerifCache cache;
        assert(!cache.loaded());
        assert(cache.request()["buckets"].size() == 0);
        const auto first = qrprotec::Json::parse(R"({"buckets": {
          "3": {"hash": "aaa", "records": {"i:compre1": {"iid": "compre1", "type_name": "Compresses", "reported": false},
                                          "i:compre2": {"iid": "compre2", "type_name": "Compresses"}}},
          "7": {"hash": "bbb", "records": {"l:bplus1": {"id": "bplus1", "name": "B+ 1", "items": [], "missing_items": [],
              "descendants": [{"id": "soin1", "name": "Sac de soin", "items": ["compre1", "compre2"], "missing_items": [],
                               "optional_items": ["compre2"]}]},
                                          "t:compre": {"type": "compre", "name": "Compresses"}}},
          "9": {"hash": "ccc", "records": {}}}})");
        assert(cache.apply(first).size() == 4);
        assert(cache.loaded() && cache.size() == 4);
        assert(cache.request()["buckets"]["3"].str() == "aaa");
        assert(cache.root_of("soin1") == "bplus1" && cache.root_of("bplus1") == "bplus1" && cache.root_of("x").empty());
        const qrprotec::Json lot = cache.lot("bplus1");
        const qrprotec::Json &bag = lot["descendants"][0];
        assert(bag["items"].size() == 2 && bag["items"][0]["type_name"].str() == "Compresses");
        assert(!bag["items"][0]["optional"].boolean() && bag["items"][1]["optional"].boolean());
        assert(cache.type("compre") && !cache.pack("x"));
        // seau 3 change : compre1 signale, compre2 disparu ; seau 7 inchange (pas renvoye)
        const auto changed = cache.apply(qrprotec::Json::parse(R"({"buckets": {
          "3": {"hash": "ddd", "records": {"i:compre1": {"iid": "compre1", "type_name": "Compresses", "reported": true}}}}})"));
        assert(changed.size() == 2);
        assert((*cache.item("compre1"))["reported"].boolean() && !cache.item("compre2"));
        assert(cache.request()["buckets"]["3"].str() == "ddd" && cache.request()["buckets"]["7"].str() == "bbb");
        const qrprotec::Json after = cache.lot("bplus1");
        assert(after["descendants"][0]["items"][1]["iid"].str() == "compre2"); // detail perdu, iid garde

        // file d'attente des envois, gardee dans un fichier
        const auto file = std::filesystem::temp_directory_path() / "qrprotec-outbox-test.json";
        std::filesystem::remove(file);
        {
            qrprotec::VerifOutbox outbox;
            outbox.load(file);
            assert(outbox.empty());
            outbox.push({ qrprotec::Json::parse(R"({"lots": [{"id": "soin1"}], "step": true})"), "Sac de soin", "13:02" });
            outbox.push({ qrprotec::Json::parse(R"({"lots": [{"id": "bplus1"}]})"), "B+ 1", "13:05" });
        }
        qrprotec::VerifOutbox again;
        again.load(file);
        assert(again.size() == 2 && again.front().label == "Sac de soin" && again.front().body["step"].boolean());
        again.pop_front();
        qrprotec::VerifOutbox last;
        last.load(file);
        assert(last.size() == 1 && last.front().label == "B+ 1");
        std::filesystem::remove(file);

        // heures jointes a l'envoi : done_at garde (heure des scans), sent_at a l'envoi
        const std::string now = qrprotec::utc_now_iso();
        assert(now.size() == 20 && now[4] == '-' && now[10] == 'T' && now.back() == 'Z');
        const qrprotec::Json queued = qrprotec::Json::parse(R"({"lots": [], "done_at": "2026-11-16T08:00:00Z"})");
        const qrprotec::Json sent   = qrprotec::verif_stamped(queued);
        assert(sent["done_at"].str() == "2026-11-16T08:00:00Z" && sent["sent_at"].str().size() == 20);
        const qrprotec::Json fresh = qrprotec::verif_stamped(qrprotec::Json::parse(R"({"lots": []})"));
        assert(fresh["done_at"].str() == fresh["sent_at"].str());
    }

    {
        // compteur d'impressions : par jour et categorie, lot fige pendant l'envoi, garde dans un fichier
        const auto file = std::filesystem::temp_directory_path() / "qrprotec-print-counts-test.json";
        std::filesystem::remove(file);
        using qrprotec::LabelSupport;
        std::string id;
        {
            qrprotec::PrintCounter counter;
            counter.load(file);
            assert(counter.pending() == 0 && counter.next_batch().is_null());
            counter.add("2026-11-12", 40.0, 30.0, LabelSupport::Direct);
            counter.add("2026-11-12", 40.04, 30.0, LabelSupport::Direct, 2); // meme categorie (au dixieme)
            counter.add("2026-11-12", 60.0, 40.0, LabelSupport::Transfer);
            assert(counter.pending() == 4);
            const qrprotec::Json batch = counter.next_batch();
            id                         = batch["batch"].str();
            assert(id.size() == 32 && batch["counts"].size() == 2);
            assert(batch["counts"][0]["count"].integer() == 3 && batch["counts"][1]["support"].str() == "transfer");
            counter.add("2026-11-13", 40.0, 30.0, LabelSupport::Direct); // pendant l'envoi : lot suivant
            assert(counter.next_batch()["batch"].str() == id && counter.next_batch()["counts"].size() == 2);
        }
        qrprotec::PrintCounter again; // redemarrage : meme lot a renvoyer, impression d'apres gardee
        again.load(file);
        assert(again.pending() == 5 && again.next_batch()["batch"].str() == id);
        again.batch_done("autre");
        assert(again.pending() == 5);
        again.batch_done(id);
        assert(again.pending() == 1);
        const qrprotec::Json next = again.next_batch();
        assert(next["batch"].str() != id && next["counts"][0]["day"].str() == "2026-11-13");
        again.batch_done(next["batch"].str());
        assert(again.pending() == 0 && again.next_batch().is_null());
        assert(qrprotec::local_day_iso().size() == 10);
        std::filesystem::remove(file);
    }

    {
        // codes d'action rapide des postes : rouleau en place, ignores par le web (pas une URL)
        qrprotec::LabelType roll;
        roll.name      = "60 x 40 mm, transfert";
        roll.width_mm  = 60.0;
        roll.height_mm = 40.0;
        roll.support   = qrprotec::LabelSupport::Transfer;
        const std::string code = qrprotec::roll_action_code(roll);
        assert(code == "qrprotec:poste/rouleau?t=60%20x%2040%20mm%2C%20transfert&w=60&h=40&s=transfer");
        const qrprotec::ParsedScan scan = qrprotec::parse_scan(code);
        assert(scan.kind == qrprotec::ScanKind::PosteAction && scan.id == "rouleau");
        assert(scan.params.at("t") == roll.name && scan.params.at("s") == "transfer" && scan.params.at("w") == "60");
        assert(qrprotec::describe_scan(scan) == "Rouleau en place : « 60 x 40 mm, transfert »");
        assert(qrprotec::parse_scan("QRPROTEC:Poste/Rouleau").id == "rouleau");
        assert(qrprotec::parse_scan("qrprotec:poste/").kind == qrprotec::ScanKind::Unknown);
        // etiquette du code, imprimee sur un autre rouleau choisi a la main
        qrprotec::LabelType small;
        small.name      = "40 x 30 mm";
        const qrprotec::TemplateDocument document = qrprotec::roll_code_document(roll, small);
        assert(document.label_type && document.label_type->name == "40 x 30 mm");
        assert(std::get< qrprotec::QrElement >(document.elements[0].content).payload == code);
        assert(qrprotec::validate(document).empty());
        const qrprotec::RasterImage image = qrprotec::render_template(document);
        assert(image.width == 320 && image.height == 240);
        if (const char *out = std::getenv("QRPROTEC_ROLL_PNG")) {
            std::string error;
            qrprotec::write_png(image, std::string(out) + "-40x30.png", error);
            qrprotec::write_png(qrprotec::render_template(qrprotec::roll_code_document(small, roll)),
                                std::string(out) + "-60x40.png", error);
        }
    }

    // etiquette d'etalonnage : cadre au bord et croix au centre, a la taille du rouleau
    {
        qrprotec::LabelType roll;
        roll.name = "60 x 40 mm";
        roll.width_mm = 60.0;
        roll.height_mm = 40.0;
        const qrprotec::TemplateDocument typed = qrprotec::calibration_document(roll, true);
        assert(typed.label_type && typed.label_type->name == "60 x 40 mm");
        assert(!qrprotec::calibration_document(roll, false).label_type);
        assert(qrprotec::validate(typed).empty());
        const qrprotec::RasterImage image = qrprotec::calibration_image(typed, roll.design_margins());
        assert(image.width == 480 && image.height == 320);
        // marge de 1 mm par defaut : bord blanc, cadre plein a 8 points du bord
        assert(roll.margins == qrprotec::LabelMargins::all(1.0) && image.at(0, 0) >= 128 && image.at(5, 80) >= 128);
        assert(image.at(8, 8) < 128 && image.at(471, 311) < 128 && image.at(471, 8) < 128 && image.at(8, 311) < 128);
        // sans marge : cadre au ras du bord
        const qrprotec::RasterImage edge = qrprotec::calibration_image(typed, qrprotec::LabelMargins{});
        assert(edge.at(0, 0) < 128 && edge.at(479, 319) < 128);
        // impression sur le type : rien en dehors du cadre des marges, meme un modele noir jusqu'au bord
        {
            qrprotec::RasterImage black{480, 320, std::vector<std::uint8_t>(480 * 320, 0)};
            qrprotec::RasterImage out;
            qrprotec::MediaSettings media;
            std::string error;
            assert(qrprotec::fit_to_label(black, qrprotec::physical_label_for(roll, 8.0), out, media, error));
            assert(out.at(0, 0) == 255 && out.at(7, 160) == 255 && out.at(472, 160) == 255 && out.at(240, 312) == 255);
            assert(out.at(8, 8) == 0 && out.at(471, 311) == 0);
            qrprotec::LabelType none = roll;
            none.margins = qrprotec::LabelMargins{};
            assert(qrprotec::fit_to_label(black, qrprotec::physical_label_for(none, 8.0), out, media, error));
            assert(out.at(0, 0) == 0);
            // une marge par cote : haut 2 mm, bas 0, gauche 0,5 mm, droite 3 mm (16, 0, 4 et 24 points)
            qrprotec::LabelType sides = roll;
            sides.margins = {2.0, 0.0, 0.5, 3.0};
            assert(qrprotec::fit_to_label(black, qrprotec::physical_label_for(sides, 8.0), out, media, error));
            assert(out.at(240, 15) == 255 && out.at(240, 16) == 0 && out.at(240, 319) == 0);
            assert(out.at(3, 160) == 255 && out.at(4, 160) == 0 && out.at(455, 160) == 0 && out.at(456, 160) == 255);
            const qrprotec::RasterImage framed = qrprotec::calibration_image(typed, sides.design_margins());
            assert(framed.at(100, 16) < 128 && framed.at(100, 15) >= 128 && framed.at(100, 319) < 128);
            assert(framed.at(4, 100) < 128 && framed.at(455, 100) < 128 && framed.at(460, 100) >= 128);
            // marge plus grande que le tiers de l'etiquette : bornee
            sides.margins.top = 20.0;
            assert(std::abs(sides.effective_margins().top - 40.0 / 3.0) < 1e-9 && sides.effective_margins().right == 3.0);
        }
        assert(image.at(240, 160) < 128 && image.at(240, 5) < 128 && image.at(5, 160) < 128); // croix
        assert(image.at(360, 80) >= 128 && image.at(420, 240) >= 128); // quarts vides (mode d'emploi en bas a gauche)
        roll.rotation = 90; // rouleau imprime en portrait : croix au centre du modele tourne
        const qrprotec::RasterImage turned = qrprotec::calibration_image(qrprotec::calibration_document(roll, true), roll.design_margins());
        assert(turned.width == 320 && turned.height == 480 && turned.at(160, 240) < 128);
        if (const char *out = std::getenv("QRPROTEC_CALIBRATION_PNG")) {
            std::string error;
            qrprotec::write_png(image, std::string(out) + "-60x40.png", error);
            qrprotec::LabelType small;
            small.name = "40 x 30 mm";
            qrprotec::write_png(qrprotec::calibration_image(qrprotec::calibration_document(small, true), small.design_margins()),
                                std::string(out) + "-40x30.png", error);
        }
    }

    // interactions systeme : erreurs remontees avec le chemin et la cause (journal + ecran)
    {
        namespace fs = std::filesystem;
        const fs::path dir = fs::temp_directory_path() / "qrprotec-system-test";
        std::error_code code;
        fs::remove_all(dir, code);
        std::string error;
        std::string content;
        assert(!qrprotec::read_file(dir / "absent.json", content, "test")); // absent : false, rien de journalise
        assert(qrprotec::write_file_atomic(dir / "sous" / "f.json", "{\"a\": 1}", "test", error));
        assert(qrprotec::read_file(dir / "sous" / "f.json", content, "test") && content == "{\"a\": 1}");
        assert(!fs::exists(dir / "sous" / "f.json.tmp"));
        assert(qrprotec::directory_access_problem(dir / "sous", true).empty());
        const std::string missing = qrprotec::directory_access_problem(dir / "nulle-part", false);
        assert(missing.find("n'existe pas") != std::string::npos && missing.find("nulle-part") != std::string::npos);
        assert(qrprotec::directory_access_problem(dir / "sous" / "f.json", false).find("pas un dossier") != std::string::npos);
        // fichier a la place du dossier parent : ecriture refusee avec la cause
        assert(!qrprotec::write_file_atomic(dir / "sous" / "f.json" / "x", "", "test", error));
        assert(error.find("f.json") != std::string::npos);
        // modele enregistre dans un dossier absent : refuse avec un message clair (avant : aucune erreur visible)
        qrprotec::TemplateDocument document;
        document.name = "Test";
        assert(!qrprotec::save_template(document, (dir / "nulle-part" / "m.qr").string(), error));
        assert(error.find("n'existe pas") != std::string::npos);
        assert(qrprotec::save_template(document, (dir / "sous" / "m.qr").string(), error));
        assert(qrprotec::sandbox_visible_path(dir) == dir); // hors Flatpak : inchange
        assert(!qrprotec::system_error_text(std::make_error_code(std::errc::permission_denied)).empty());
        fs::remove_all(dir, code);
    }

    // fermeture du poste sans reseau : un thread bloque sur le reseau n'est jamais attendu longtemps
    {
        using clock = std::chrono::steady_clock;
        const auto elapsed_ms = [](clock::time_point since) {
            return std::chrono::duration_cast<std::chrono::milliseconds>(clock::now() - since).count();
        };
        // thread qui ne rend pas la main (getaddrinfo quand le DNS ne repond plus) : detache apres le delai
        {
            qrprotec::NetworkThread thread;
            thread.start([] { std::this_thread::sleep_for(std::chrono::milliseconds(800)); });
            const auto start = clock::now();
            thread.finish(std::chrono::milliseconds(50));
            assert(elapsed_ms(start) < 400);
            assert(!thread.joinable());
            assert(qrprotec::network_threads_running() == 1);
            std::this_thread::sleep_for(std::chrono::milliseconds(1200));
            assert(qrprotec::network_threads_running() == 0);
        }
        // thread deja fini : attendu normalement
        {
            qrprotec::NetworkThread thread;
            thread.start([] {});
            thread.finish(std::chrono::seconds(5));
            assert(qrprotec::network_threads_running() == 0);
        }
#ifndef _WIN32
        // serveur qui accepte la connexion TCP mais ne repond jamais (reseau coupe derriere un proxy, serveur fige)
        const int listener = ::socket(AF_INET, SOCK_STREAM, 0);
        assert(listener >= 0);
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(::bind(listener, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == 0);
        socklen_t length = sizeof(address);
        assert(::getsockname(listener, reinterpret_cast<sockaddr*>(&address), &length) == 0);
        assert(::listen(listener, 16) == 0);
        qrprotec::ApiEndpoint endpoint;
        endpoint.url = "http://127.0.0.1:" + std::to_string(ntohs(address.sin_port));
        {
            qrprotec::WebSocketLink link;
            link.start(endpoint, "/ws/restock", "test");
            std::this_thread::sleep_for(std::chrono::milliseconds(200)); // poignee de main envoyee, sans reponse
            const auto start = clock::now();
            link.stop();
            assert(elapsed_ms(start) < 1000);
            assert(!link.running() && !link.connected());
        }
        {
            auto api = std::make_unique<qrprotec::ApiClient>();
            api->configure(endpoint);
            bool called = false;
            api->get("/api/lots/", [&called](const qrprotec::ApiResult&) { called = true; });
            std::this_thread::sleep_for(std::chrono::milliseconds(200)); // requete envoyee, sans reponse (8 s)
            const auto start = clock::now();
            api.reset();
            assert(elapsed_ms(start) < 3000);
            assert(!called);
        }
        // listener ferme : les connexions en attente sont coupees (RST), les threads laisses a leur appel finissent
        ::close(listener);
        const auto closed = clock::now();
        while (qrprotec::network_threads_running() > 0 && elapsed_ms(closed) < 3000)
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        assert(qrprotec::network_threads_running() == 0);
#endif
    }

    return 0;
}
