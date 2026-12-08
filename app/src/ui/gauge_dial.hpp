/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          gauge_dial.hpp
        -\-    _|__
         |\___/  . \        Created on 08 Dec. 2026 at 22:30
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

// Cadran des jauges de pression (bouteilles d'O2, gauges.py du serveur, gauge.js du web) : zones de couleur dans
// l'ordre depuis 0 (ItemType.gauge_zones, la derniere finit au maximum du cadran) et graduations chiffrees choisies
// (ItemType.gauge_ticks, vides : automatiques). Le blanc d'un cadran (au-dessus du vert) compte comme le vert,
// l'orange comme le jaune.

#include "../core/json.hpp"
#include "imgui.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>


struct GaugeZone {
    int         to = 0;      // fin de la zone (bar), exclue sauf pour la derniere
    std::string color;       // red, orange, yellow, green, white
};

struct GaugeColor {
    const char *code;
    const char *name;
    ImU32       rgba;
    const char *state; // ce qu'elle vaut pour le verdict : red, yellow, green
};

inline constexpr GaugeColor kGaugeColors[] = {
    { "red", "Rouge", IM_COL32(211, 47, 47, 255), "red" },
    { "orange", "Orange (comme le jaune)", IM_COL32(239, 125, 26, 255), "yellow" },
    { "yellow", "Jaune", IM_COL32(249, 198, 35, 255), "yellow" },
    { "green", "Vert", IM_COL32(46, 157, 70, 255), "green" },
    { "white", "Blanc (comme le vert)", IM_COL32(255, 255, 255, 255), "green" },
};

inline int gauge_color_index(const std::string &code) {
    for (int i = 0; i < static_cast< int >(std::size(kGaugeColors)); ++i)
        if (code == kGaugeColors[i].code)
            return i;
    return 3; // vert
}

inline std::vector< GaugeZone > default_gauge_zones(int max = 315) {
    return { { 50, "red" }, { 100, "yellow" }, { std::max(101, max), "green" } };
}

// Zones d'un type ou d'un item (JSON du serveur), par defaut rouge / jaune / vert
inline std::vector< GaugeZone > gauge_zones_of(const qrprotec::Json &item) {
    std::vector< GaugeZone > zones;
    for (const qrprotec::Json &zone : item["gauge_zones"].items())
        zones.push_back({ zone["to"].integer(), zone["color"].str("green") });
    return zones.empty() ? default_gauge_zones(item["gauge_max"].integer(315)) : zones;
}

inline int gauge_max_of(const std::vector< GaugeZone > &zones) { return zones.empty() ? 315 : std::max(1, zones.back().to); }

// « red », « yellow » ou « green » d'une pression
inline std::string gauge_state(const std::vector< GaugeZone > &zones, int level) {
    for (const GaugeZone &zone : zones)
        if (level < zone.to)
            return kGaugeColors[gauge_color_index(zone.color)].state;
    return zones.empty() ? "green" : kGaugeColors[gauge_color_index(zones.back().color)].state;
}

// Graduations chiffrees : celles choisies (bornees au maximum), sinon un pas rond pour 4 a 8 graduations
inline std::vector< int > gauge_ticks(const std::vector< int > &chosen, int max) {
    std::vector< int > ticks;
    for (const int tick : chosen)
        if (tick >= 0 && tick <= max)
            ticks.push_back(tick);
    if (!ticks.empty())
        return ticks;
    int step = 1000;
    for (const int candidate : { 5, 10, 20, 25, 50, 100, 200, 250, 500 })
        if (max / candidate <= 8) {
            step = candidate;
            break;
        }
    for (int value = 0; value <= max; value += step)
        ticks.push_back(value);
    return ticks;
}

inline std::vector< int > gauge_ticks_of(const qrprotec::Json &item) {
    std::vector< int > chosen;
    for (const qrprotec::Json &tick : item["gauge_ticks"].items())
        chosen.push_back(tick.integer());
    return gauge_ticks(chosen, gauge_max_of(gauge_zones_of(item)));
}

// Cadran circulaire (comme le web) de `side` pixels a la position du curseur : zones sur un fond gris (qui borde le
// blanc), graduations, aiguille a `needle` bar (< 0 : sans aiguille). Angles d'horloge (0 en haut, sens horaire).
inline void draw_gauge_dial(const std::vector< GaugeZone > &zones, const std::vector< int > &ticks, int start_angle,
                            int end_angle, float side, int needle) {
    const ImVec2 origin = ImGui::GetCursorScreenPos();
    ImGui::Dummy(ImVec2(side, side));
    ImDrawList  *draw   = ImGui::GetWindowDrawList();
    const ImVec2 center(origin.x + side / 2.0f, origin.y + side / 2.0f);
    const float  radius = side * 0.40f;
    const int    max    = gauge_max_of(zones);
    int          sweep  = ((end_angle - start_angle) % 360 + 360) % 360;
    if (sweep == 0)
        sweep = 360;
    const auto angle = [&](int value) {
        const float clock = static_cast< float >(start_angle)
                            + static_cast< float >(sweep) * static_cast< float >(std::clamp(value, 0, max))
                                  / static_cast< float >(max);
        return (clock - 90.0f) * 3.14159265f / 180.0f;
    };
    const auto at = [&](int value, float r) {
        return ImVec2(center.x + r * std::cos(angle(value)), center.y + r * std::sin(angle(value)));
    };
    draw->AddCircleFilled(center, side * 0.49f, IM_COL32(255, 255, 255, 255), 64);
    draw->AddCircle(center, side * 0.49f, IM_COL32(170, 170, 170, 255), 64, 1.5f);
    const auto arc = [&](int from, int to, ImU32 color, float width) {
        if (to <= from)
            return;
        draw->PathArcTo(center, radius, angle(from), angle(to), 48);
        draw->PathStroke(color, 0, width);
    };
    arc(0, max, IM_COL32(150, 150, 150, 255), side * 0.11f);
    int from = 0;
    for (const GaugeZone &zone : zones) {
        arc(from, std::min(zone.to, max), kGaugeColors[gauge_color_index(zone.color)].rgba, side * 0.085f);
        from = zone.to;
    }
    for (const int value : ticks) {
        draw->AddLine(at(value, radius * 0.80f), at(value, radius * 0.68f), IM_COL32(40, 40, 40, 255), 1.5f);
        const std::string text = std::to_string(value);
        const ImVec2      size = ImGui::CalcTextSize(text.c_str());
        const ImVec2      pos  = at(value, radius * 0.50f);
        draw->AddText(ImVec2(pos.x - size.x / 2.0f, pos.y - size.y / 2.0f), IM_COL32(40, 40, 40, 255), text.c_str());
    }
    if (needle >= 0)
        draw->AddLine(center, at(needle, radius * 0.9f), IM_COL32(17, 17, 17, 255), 3.0f);
    draw->AddCircleFilled(center, side * 0.04f, IM_COL32(17, 17, 17, 255));
}
