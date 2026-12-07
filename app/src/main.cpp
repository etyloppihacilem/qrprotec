#include "imgui.h"
#include "imgui_impl_glfw.h"
#include "imgui_impl_opengl3.h"
#include "implot.h"
#include "app/app.hpp"
#include "core/fonts.hpp"
#include "printer/logging.hpp"
#include "ui/inateck.hpp"
#include "ui/widgets.hpp"
#include "core/system.hpp"
#include "net/network_thread.hpp"

#include <GLFW/glfw3.h>
#include "stb_image.h"
#include "window_icon.hpp"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <thread>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

// Bleu de la marque (#004c98) a la place du bleu par defaut d'ImGui : memes transparences, mais les fonds sous du
// texte noir (boutons, en-tetes, onglets, champs) restent assez clairs pour etre lus
static void apply_brand_blue(ImGuiStyle& style)
{
    const ImVec4 brand(0.0f, 76.0f / 255.0f, 152.0f / 255.0f, 1.0f);
    for (int i = 0; i < ImGuiCol_COUNT; ++i) {
        ImVec4& c = style.Colors[i];
        float h = 0.0f, s = 0.0f, v = 0.0f;
        ImGui::ColorConvertRGBtoHSV(c.x, c.y, c.z, h, s, v);
        if (s < 0.25f || h < 0.5f || h > 0.75f)
            continue;  // pas un bleu (gris, orange des histogrammes...)
        const std::string name = ImGui::GetStyleColorName(i);
        const bool under_text = name.rfind("Button", 0) == 0 || name.rfind("Header", 0) == 0 ||
                                name.rfind("Tab", 0) == 0 || name.rfind("FrameBg", 0) == 0 ||
                                name == "TextSelectedBg";
        float alpha = c.w;
        if (under_text && name.find("Overline") == std::string::npos) {
            if (c.w > 0.99f && s < 0.4f)
                alpha = 0.30f;  // bleu pale opaque (onglet choisi) : teinte claire du bleu de la marque
            else
                alpha = std::min(alpha, name.find("Active") != std::string::npos ? 0.70f : 0.55f);
        }
        c = ImVec4(brand.x, brand.y, brand.z, alpha);
    }
}

// Icone de la fenetre sous X11 (barre des taches, Alt+Tab). Sous Wayland, le bureau prend l'icone du
// fichier qrprotec.desktop designe par l'app_id de la fenetre (GLFW_WAYLAND_APP_ID).
static void set_window_icon(GLFWwindow* window)
{
#ifdef GLFW_PLATFORM_WAYLAND
    if (glfwGetPlatform() == GLFW_PLATFORM_WAYLAND)
        return;  // non pris en charge : GLFW afficherait une erreur
#endif
    const std::pair<const unsigned char*, int> sources[] = {
        { window_icon_192_png, static_cast<int>(sizeof(window_icon_192_png)) },
        { window_favicon_png, static_cast<int>(sizeof(window_favicon_png)) },
    };
    GLFWimage images[2];
    int count = 0;
    for (const auto& [data, size] : sources) {
        int width = 0;
        int height = 0;
        int channels = 0;
        unsigned char* pixels = stbi_load_from_memory(data, size, &width, &height, &channels, 4);
        if (pixels)
            images[count++] = GLFWimage{ width, height, pixels };
    }
    if (count > 0)
        glfwSetWindowIcon(window, count, images);
    for (int index = 0; index < count; ++index)
        stbi_image_free(images[index].pixels);
}

static void glfw_error_callback(int error, const char* description)
{
    qrprotec::error_log("GLFW " + std::to_string(error) + " : " + (description ? description : "?"), "fenêtre");
}

static qrprotec::Inateck* active_inateck = nullptr;
static qrprotec::App* active_app = nullptr;

// Rendu a la demande : sur un ecran virtuel (kiosk) glfwSwapInterval ne limite rien et la boucle tournait
// a 100 % d'un coeur. On plafonne a ~60 images/s apres une entree, puis on attend les evenements en
// redessinant ~10 fois par seconde (scans du SDK, notifications, minuteries) quand rien ne se passe.
using frame_clock = std::chrono::steady_clock;
static constexpr auto active_frame_period = std::chrono::microseconds(1000000 / 60);
static constexpr double idle_wait_seconds = 0.1;
static constexpr auto active_duration = std::chrono::seconds(2);
static frame_clock::time_point last_input_time{};

static void note_input()
{
    last_input_time = frame_clock::now();
}

// Image deja a l'ecran : au repos, l'interface est redessinee ~10 fois par seconde (scans du SDK, minuteries) mais
// presque toujours a l'identique. On ne l'envoie a la carte graphique (et a l'ecran) que si ses sommets, ses
// textures, sa taille ou son fond ont change : sur un portable 15 W le processeur graphique integre partage
// l'enveloppe de chauffe du processeur, et sans acceleration (llvmpipe) chaque image coutait ~13 % d'un coeur.
static bool redraw_forced = true;

static void force_redraw()
{
    redraw_forced = true;
}

static std::size_t frame_signature(const ImDrawData* data, int width, int height, const ImVec4& background)
{
    std::size_t signature = 1469598103934665603ULL;
    const auto mix = [&signature](const void* bytes, std::size_t size) {
        const std::size_t value = std::hash<std::string_view>{}(std::string_view(static_cast<const char*>(bytes), size));
        signature ^= value + 0x9e3779b97f4a7c15ULL + (signature << 6) + (signature >> 2);
    };
    mix(&width, sizeof(width));
    mix(&height, sizeof(height));
    mix(&background, sizeof(background));
    mix(&data->DisplayPos, sizeof(data->DisplayPos));
    mix(&data->FramebufferScale, sizeof(data->FramebufferScale));
    for (const ImDrawList* list : data->CmdLists) {
        mix(list->VtxBuffer.Data, static_cast<std::size_t>(list->VtxBuffer.size_in_bytes()));
        mix(list->IdxBuffer.Data, static_cast<std::size_t>(list->IdxBuffer.size_in_bytes()));
        for (const ImDrawCmd& command : list->CmdBuffer) {
            const ImTextureID texture = command.GetTexID();
            mix(&command.ClipRect, sizeof(command.ClipRect));
            mix(&texture, sizeof(texture));
            mix(&command.VtxOffset, sizeof(command.VtxOffset));
            mix(&command.IdxOffset, sizeof(command.IdxOffset));
            mix(&command.ElemCount, sizeof(command.ElemCount));
            if (command.UserCallback != nullptr)
                return 0; // rappel utilisateur : toujours redessine
        }
    }
    return signature;
}

static bool textures_pending(const ImDrawData* data)
{
    if (data->Textures == nullptr)
        return false;
    for (const ImTextureData* texture : *data->Textures)
        if (texture->Status != ImTextureStatus_OK)
            return true;
    return false;
}

static void note_activity()
{
    note_input();
    if (active_app)
        active_app->note_activity();
}

// Police avec accents francais ; la police par defaut d'ImGui reste utilisee si aucune n'est trouvee.
static void load_font(float size)
{
    ImGuiIO& io = ImGui::GetIO();
    const std::string& path = qrprotec::ui_font_path();
    if (path.empty() || !io.Fonts->AddFontFromFileTTF(path.c_str(), size))
        qrprotec::error_log("Aucune police avec accents chargée" + (path.empty() ? std::string() : " (" + path + ")")
                            + " : installez DejaVu Sans ou définissez QRPROTEC_FONT", "polices");
    else
        qrprotec::debug_log("Police : " + path);
    // police grasse pour le texte des boutons de signalement (gras synthetique a defaut)
    const std::string& bold = qrprotec::bold_font_path();
    if (!bold.empty() && io.Fonts->Fonts.Size > 0)
        qrprotec::set_bold_font(io.Fonts->AddFontFromFileTTF(bold.c_str(), size));
    // chasse fixe : blocs de code du lecteur de documentation (Administration > Documentation)
    const std::string& mono = qrprotec::mono_font_path();
    if (!mono.empty() && io.Fonts->Fonts.Size > 0)
        qrprotec::set_mono_font(io.Fonts->AddFontFromFileTTF(mono.c_str(), size));
    ImGui::GetStyle().FontSizeBase = size;
}

// Entree transmise a ImGui : si des caracteres viennent d'arriver en rafale, c'est la fin d'un scan de douchette en
// mode clavier, qui ne doit pas valider un dialogue (enter_pressed() de widgets.hpp)
static void imgui_key(GLFWwindow* window, int key, int scancode, int action, int mods)
{
    if (action == GLFW_PRESS && (key == GLFW_KEY_ENTER || key == GLFW_KEY_KP_ENTER))
        qrprotec::note_enter_key();
    ImGui_ImplGlfw_KeyCallback(window, key, scancode, action, mods);
}

static void hid_key_callback(GLFWwindow* window, int key, int scancode, int action, int mods)
{
    note_activity();
    if (!active_inateck)
        return imgui_key(window, key, scancode, action, mods);
    const qrprotec::Inateck::HidKeyResult result = active_inateck->handle_hid_key(key, action);
    for (const unsigned int character : result.replay)
        ImGui_ImplGlfw_CharCallback(window, character);
    if (!result.consume)
        imgui_key(window, key, scancode, action, mods);
}

static void hid_char_callback(GLFWwindow* window, unsigned int character)
{
    note_input();
    // Alt de gauche + lettre : raccourci d'un bouton, la lettre ne doit pas s'ecrire dans le champ actif
    // (Alt Gr, qui tape @ # { sur un clavier francais, n'est pas concerne)
    if (glfwGetKey(window, GLFW_KEY_LEFT_ALT) == GLFW_PRESS && glfwGetKey(window, GLFW_KEY_LEFT_CONTROL) != GLFW_PRESS
        && glfwGetKey(window, GLFW_KEY_RIGHT_CONTROL) != GLFW_PRESS)
        return;
    qrprotec::note_typed_character(); // a l'arrivee, meme si la douchette retient le caractere un instant
    if (!active_inateck)
        return ImGui_ImplGlfw_CharCallback(window, character);
    for (const unsigned int replay : active_inateck->handle_hid_character(character))
        ImGui_ImplGlfw_CharCallback(window, replay);
}

static void hid_focus_callback(GLFWwindow* window, int focused)
{
    note_input();
    if (active_inateck)
        active_inateck->handle_window_focus(focused != 0);
    ImGui_ImplGlfw_WindowFocusCallback(window, focused);
}

static void imgui_cursor_enter_callback(GLFWwindow* window, int entered)
{
    note_input();
    ImGui_ImplGlfw_CursorEnterCallback(window, entered);
}

static void imgui_cursor_position_callback(GLFWwindow* window, double x, double y)
{
    note_input();
    ImGui_ImplGlfw_CursorPosCallback(window, x, y);
}

static void imgui_mouse_button_callback(GLFWwindow* window, int button, int action, int mods)
{
    note_input();
    ImGui_ImplGlfw_MouseButtonCallback(window, button, action, mods);
}

static void imgui_scroll_callback(GLFWwindow* window, double xoffset, double yoffset)
{
    note_input();
    ImGui_ImplGlfw_ScrollCallback(window, xoffset, yoffset);
}

#ifdef _WIN32
// Windows (zip portable) : comme le lanceur qrprotec-front sous Linux / macOS, les modeles fournis (templates\ a
// cote de l'executable) sont copies au premier lancement dans %APPDATA%\QRProtec\templates, modifiable, sans
// ecraser ceux deja modifies. Les polices sont lues dans fonts\ a cote de l'executable.
static void prepare_windows_user_files()
{
    namespace fs = std::filesystem;
    if (const char* forced = std::getenv("QRPROTEC_TEMPLATES_DIR"); forced && *forced)
        return;
    const fs::path config = qrprotec::user_config_dir();
    if (config.empty())
        return;
    const fs::path templates = config / "templates";
    std::error_code error;
    fs::create_directories(templates, error);
    const fs::path bundled = qrprotec::executable_dir() / "templates";
    if (fs::is_directory(bundled, error))
        fs::copy(bundled, templates, fs::copy_options::recursive | fs::copy_options::skip_existing, error);
    if (error)
        qrprotec::error_log("Modèles fournis non copiés dans " + templates.string() + " : " + error.message(), "modèles");
    _putenv_s("QRPROTEC_TEMPLATES_DIR", templates.string().c_str());
}
#endif

int main(int argc, char** argv)
{
#ifdef _WIN32
    prepare_windows_user_files();
#endif
    bool verbose = false;
    for (int index = 1; index < argc; ++index) {
        if (std::string(argv[index]) == "--verbose" || std::string(argv[index]) == "-v") {
            verbose = true;
        } else {
            std::fprintf(stderr, "Usage: %s [--verbose]\n", argv[0]);
            return 2;
        }
    }
    qrprotec::set_verbose_logging(verbose);
    glfwSetErrorCallback(glfw_error_callback);
    const bool kiosk = std::getenv("QRPROTEC_KIOSK") != nullptr;
#ifdef GLFW_WAYLAND_LIBDECOR
    // Kiosk : pas de libdecor, qui reserve une barre de titre ou des ombres que Cage ne dessine pas
    // (bandes noires autour de l'interface, ou la souris peut aller mais ou rien n'est affiche)
    if (kiosk)
        glfwInitHint(GLFW_WAYLAND_LIBDECOR, GLFW_WAYLAND_DISABLE_LIBDECOR);
#endif
    if (!glfwInit()) {
        qrprotec::error_log("Initialisation de la fenêtre impossible (GLFW) : pas d'affichage X11 / Wayland ?", "fenêtre");
        return 1;
    }

#ifdef __APPLE__
    // macOS ne fournit OpenGL 3 qu'en profil core (GLSL 150, choisi par ImGui_ImplOpenGL3_Init)
    glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
    glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 2);
    glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
    glfwWindowHint(GLFW_OPENGL_FORWARD_COMPAT, GL_TRUE);
#else
    glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
    glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 0);
#endif
    // identifiant de l'application : le bureau y associe qrprotec.desktop (nom, icone)
    glfwWindowHintString(GLFW_X11_CLASS_NAME, "qrprotec");
    glfwWindowHintString(GLFW_X11_INSTANCE_NAME, "qrprotec");
#ifdef GLFW_WAYLAND_APP_ID
    glfwWindowHintString(GLFW_WAYLAND_APP_ID, "qrprotec");
#endif
    // Kiosk (qrprotec-kiosk-session, Cage) : fenetre sans decorations a la taille de l'ecran, que
    // Cage agrandit a toute la sortie. Pas de plein ecran GLFW : sous Wayland, GLFW pose alors un
    // inhibiteur de veille (zwp_idle_inhibitor_v1) et swayidle n'eteint jamais l'ecran.
    int window_width = 1280;
    int window_height = 800;
    if (kiosk) {
        glfwWindowHint(GLFW_DECORATED, GLFW_FALSE);
        GLFWmonitor* monitor = glfwGetPrimaryMonitor();
        const GLFWvidmode* mode = monitor != nullptr ? glfwGetVideoMode(monitor) : nullptr;
        if (mode != nullptr) {
            window_width = mode->width;
            window_height = mode->height;
        }
    } else {
        // poste de bureau (Linux, macOS, Windows) : fenetre agrandie a tout l'ecran (pas en plein ecran)
        glfwWindowHint(GLFW_MAXIMIZED, GLFW_TRUE);
    }
    GLFWwindow* window = glfwCreateWindow(window_width, window_height, "QRProtec", nullptr, nullptr);
    if (window == nullptr) {
        qrprotec::error_log("Création de la fenêtre impossible (OpenGL 3 indisponible ?)", "fenêtre");
        glfwTerminate();
        return 1;
    }
    set_window_icon(window);
    glfwMakeContextCurrent(window);
    glfwSwapInterval(1);

    IMGUI_CHECKVERSION();
    ImGui::CreateContext();
    ImPlot::CreateContext();
    ImGuiIO& io = ImGui::GetIO();
    io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;
    // la disposition est geree par l'application (disposition par defaut restauree apres inactivite)
    io.IniFilename = nullptr;
    ImGui::StyleColorsLight();
    apply_brand_blue(ImGui::GetStyle());
    ImGui::GetStyle().FrameRounding = 3.0f;

    qrprotec::Inateck inateck;
    active_inateck = &inateck;
    glfwSetKeyCallback(window, hid_key_callback);
    glfwSetCharCallback(window, hid_char_callback);
    glfwSetWindowFocusCallback(window, hid_focus_callback);
    ImGui_ImplGlfw_InitForOpenGL(window, false);
    glfwSetCursorEnterCallback(window, imgui_cursor_enter_callback);
    glfwSetCursorPosCallback(window, imgui_cursor_position_callback);
    glfwSetMouseButtonCallback(window, imgui_mouse_button_callback);
    glfwSetScrollCallback(window, imgui_scroll_callback);
    ImGui_ImplOpenGL3_Init(nullptr);

    // detruite avant le contexte OpenGL (textures de l'editeur)
    auto app = std::make_unique<qrprotec::App>(inateck);
    active_app = app.get();
    load_font(app->settings.font_size);
    glfwSetWindowSizeCallback(window, [](GLFWwindow*, int, int) { note_input(); force_redraw(); });
    glfwSetWindowRefreshCallback(window, [](GLFWwindow*) { note_input(); force_redraw(); });
    glfwSetFramebufferSizeCallback(window, [](GLFWwindow*, int, int) { force_redraw(); });
    // fichier de configuration d'un front (.qrprotec) depose sur la fenetre : propose a l'import
    glfwSetDropCallback(window, [](GLFWwindow*, int count, const char** paths) {
        note_input();
        if (active_app && count > 0 && paths[0])
            active_app->file_dropped(paths[0]);
    });
    frame_clock::time_point frame_start = frame_clock::now();
    std::size_t shown_signature = 0;
    while (!glfwWindowShouldClose(window)) {
        inateck.begin_poll();
        if (frame_clock::now() - last_input_time < active_duration) {
            // actif : plafond d'images/s meme sans vsync
            std::this_thread::sleep_until(frame_start + active_frame_period);
            glfwPollEvents();
        } else {
            // inactif : endormi jusqu'a la prochaine entree, ou au plus idle_wait_seconds
            glfwWaitEventsTimeout(idle_wait_seconds);
        }
        frame_start = frame_clock::now();
        for (const unsigned int character : inateck.flush_hid_characters())
            ImGui_ImplGlfw_CharCallback(window, character);
        ImGui_ImplOpenGL3_NewFrame();
        ImGui_ImplGlfw_NewFrame();
        qrprotec::new_frame();
        app->begin_frame();
        app->draw();
        if (app->quit_requested)
            glfwSetWindowShouldClose(window, GLFW_TRUE);
        if (std::exchange(app->focus_requested, false)) {
            // connexion validee dans le navigateur : l'application repasse devant. Wayland refuse de donner le
            // focus a une fenetre : on demande seulement l'attention (barre des taches)
#ifdef GLFW_PLATFORM_WAYLAND
            if (glfwGetPlatform() == GLFW_PLATFORM_WAYLAND)
                glfwRequestWindowAttention(window);
            else
#endif
                glfwFocusWindow(window);
        }

        ImGui::Render();

        int display_width = 0;
        int display_height = 0;
        glfwGetFramebufferSize(window, &display_width, &display_height);
        // fond orange en mode privilegie
        const ImVec4 background = app->background_color();
        ImDrawData* draw_data = ImGui::GetDrawData();
        const std::size_t signature = frame_signature(draw_data, display_width, display_height, background);
        const bool texture_changed = qrprotec::take_texture_changed();
        if (!redraw_forced && !texture_changed && signature != 0 && signature == shown_signature
            && !textures_pending(draw_data))
            continue; // image identique a celle de l'ecran
        redraw_forced = false;
        shown_signature = signature;
        glViewport(0, 0, display_width, display_height);
        glClearColor(background.x, background.y, background.z, background.w);
        glClear(GL_COLOR_BUFFER_BIT);
        ImGui_ImplOpenGL3_RenderDrawData(draw_data);
        glfwSwapBuffers(window);
    }

    active_app = nullptr;
    // fenetre retiree tout de suite : la suite (fin des threads, mise a jour) ne doit pas laisser une fenetre figee
    glfwHideWindow(window);
    glfwPollEvents();
    // mise a jour telechargee (macOS) : installee maintenant que l'application se ferme
    app->updater.on_exit();
    app.reset();
    ImGui_ImplOpenGL3_Shutdown();
    ImGui_ImplGlfw_Shutdown();
    ImPlot::DestroyContext();
    ImGui::DestroyContext();
    active_inateck = nullptr;
    glfwDestroyWindow(window);
    glfwTerminate();
    if (qrprotec::network_threads_running() > 0) {
        // un appel reseau sans reponse (serveur ou DNS injoignable) n'a pas ete attendu : sortie sans les destructeurs
        // des objets statiques (OpenSSL, journal), que ce thread utilise peut-etre encore
        std::fflush(nullptr);
        std::_Exit(0);
    }
    return 0;
}
