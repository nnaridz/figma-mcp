export interface DesignSkill {
  id: string;
  category: string;
  platform: string;
  appliesWhen: string;
  principles: string[];
  commonMistakes: string[];
  constructionRecipes: Record<string, string[]>;
  recommendedTokens: Record<string, string>;
}

export const VISUAL_CRITIC_RUBRIC = {
  targetScore: 85,
  maxIterations: 5,
  criteria: [
    {
      name: "Visual craftsmanship",
      weight: 20,
      check: "Silhouette, layering, bevels/highlights, clean edges",
    },
    {
      name: "Art direction & style relevance",
      weight: 15,
      check: "Authentic to requested genre/platform, not generic web UI",
    },
    {
      name: "Composition & hierarchy",
      weight: 15,
      check: "Clear focal point, balanced whitespace, unmistakable primary CTA",
    },
    {
      name: "Component consistency",
      weight: 10,
      check: "Uniform outline weight, light direction, radii, and elevation",
    },
    {
      name: "Typography & readability",
      weight: 10,
      check: "Clear scale, legible at gameplay/mobile size, zero clipping",
    },
    {
      name: "Color, contrast & materials",
      weight: 10,
      check: "Intentional palette, readable text contrast, convincing surfaces",
    },
    {
      name: "Functional usability",
      weight: 10,
      check: "Comfortable hit targets, clear normal/selected/disabled states",
    },
    {
      name: "Structural Figma quality",
      weight: 10,
      check: "Auto-layout, semantic layer names, zero audit_design criticals",
    },
  ],
  workflow: [
    "1. DISCOVER & DIRECT: Establish art direction (palette, light direction, outline weight, typography, component list).",
    "2. RESEARCH & MEMORY: Call search_references and retrieve_design_memory before building.",
    "3. BUILD: Use create_tree to create cohesive, editable auto-layout structures in one call.",
    "4. SNAPSHOT & RENDER: Call snapshot_design + render_design (which returns real PNG images + audit_design).",
    "5. CRITIQUE & REFINE: Inspect the rendered image critically against the rubric. Fix concrete defects with batch_update_nodes.",
    "6. VERIFY & LEARN: Re-render to confirm score improved (restore_design_snapshot on regression). Save validated patterns or failures.",
  ],
};

export const DESIGN_SKILLS: DesignSkill[] = [
  {
    id: "game_ui_cartoon",
    category: "game_ui",
    platform: "mobile",
    appliesWhen: "Casual RPG, Roblox, mobile adventure, hyper-casual, or playful game interfaces.",
    principles: [
      "Consistent upper-left directional lighting across every button, panel, and badge.",
      "Tactile 3D depth: dark outer outline + darker lower lip/extrusion + vibrant vertical gradient face + crisp top inner specular highlight.",
      "Chunky, rounded typography (Black/ExtraBold) with hard dark drop shadow (blur 0–2, y 2–4) for readability over busy scenes.",
      "Distinct rarity tiers (Common slate, Rare azure, Epic violet, Legendary gold) with matching glow/border cues.",
      "Never use flat single-color rectangles or generic SaaS drop shadows.",
    ],
    commonMistakes: [
      "Flat buttons without a lower depth lip or top specular highlight.",
      "Inconsistent outline weights across sibling components.",
      "Blurry low-opacity web shadows instead of crisp, grounded game shadows.",
      "Text touching button borders or overflowing fixed boxes.",
    ],
    constructionRecipes: {
      layered_button: [
        "Outer container with dark ink stroke (4–5px INSIDE) and solid hard drop shadow (y: 6–8, blur: 0).",
        "Vertical LINEAR gradient fill (angle 90, brighter top stop -> deeper saturated bottom stop).",
        "Top INNER_SHADOW highlight (#FFFFFF, opacity 0.4–0.5, y: 4–5, blur: 0) for glossy bevel.",
        "Bottom INNER_SHADOW lip (darker shade of base color, opacity 0.45, y: -6, blur: 0) for physical thickness.",
        "Centered bold uppercase label with dark hard drop shadow (y: 2–3, blur: 0).",
      ],
      dialog_panel: [
        "Deep saturated backdrop gradient (angle 90) with thick dark outer stroke (5–6px) and subtle inner rim.",
        "Floating header banner or centered title with dedicated close button (red gradient pill/rounded square) on top-right.",
        "Recessed inset content well (darker semi-transparent fill + top inner shadow) separating reward/inventory cards from the outer frame.",
        "Single unmistakable primary CTA centered at the bottom.",
      ],
      currency_chip: [
        "Pill-shaped dark translucent track (opacity 0.35–0.45, cornerRadius 999) with subtle light rim stroke.",
        "Oversized circular/vector icon badge on the left with gradient + specular highlight.",
        "High-contrast tabular bold value + optional green '+' action pill on the right.",
      ],
    },
    recommendedTokens: {
      outlineColor: "#1A1240",
      outlineWeight: "4px cards / 5px primary CTA / 6px panels",
      primaryCta: "LINEAR 90° #7CFF6B -> #1FBF4A",
      goldAccent: "LINEAR 90° #FFE36E -> #F08C00",
      dangerClose: "LINEAR 90° #FF6B6B -> #D62F4B",
    },
  },
  {
    id: "game_ui_fantasy",
    category: "game_ui",
    platform: "cross_platform",
    appliesWhen: "RPG, medieval, dark fantasy, strategy, or card-battler game interfaces.",
    principles: [
      "Warm metallic trims (aged gold/bronze gradients) framing deep obsidian, slate, or parchment surfaces.",
      "Crisp inner bevels (1px warm highlight top, 2px dark shadow bottom) instead of cartoonish thick black strokes.",
      "High-contrast serif or chiseled display headers paired with clean legible body sans.",
      "Controlled ambient glow only on active/legendary focal points.",
    ],
    commonMistakes: [
      "Overusing neon glows that wash out text contrast.",
      "Muddy mid-gray palettes with no value separation between frame, well, and card.",
    ],
    constructionRecipes: {
      ornamental_panel: [
        "Dark slate/charcoal gradient body (#24222D -> #15141B) with 2px metallic bronze/gold stroke.",
        "Inner recessed border frame (1px gold at 35% opacity) inset by 6–8px.",
        "Header ribbon with centered uppercase title and subtle letter-spacing (2–4px).",
      ],
    },
    recommendedTokens: {
      surface: "#1B1924",
      well: "#111018",
      goldTrim: "#D4A853",
      textPrimary: "#F5EFE0",
      textMuted: "#A9A1B8",
    },
  },
  {
    id: "apple_ios",
    category: "ios",
    platform: "ios",
    appliesWhen: "Native iOS / iPadOS mobile apps, settings screens, utilities, and consumer apps.",
    principles: [
      "Clarity, deference, and depth: content leads, chrome recedes.",
      "Minimum 44x44pt touch targets; 16pt horizontal screen margins; 8pt/12pt/16pt/24pt spacing rhythm.",
      "Grouped inset cards (#FFFFFF on #F2F2F7 light, #1C1C1E on #000000 dark) with 12–16px radii and subtle 1px hairlines.",
      "Clear SF-style hierarchy: Large Title 34pt Bold, Headline 17pt SemiBold, Body 17pt Regular, Footnote 13pt.",
    ],
    commonMistakes: [
      "Heavy drop shadows on every list row instead of clean grouped surfaces and subtle separators.",
      "Ignoring top status bar / safe area and bottom home indicator spacing.",
    ],
    constructionRecipes: {
      grouped_settings_section: [
        "Uppercase 13pt muted section header with 16px left padding.",
        "Rounded 12px white/elevated surface container with VERTICAL auto-layout.",
        "44–52px horizontal rows: 28px rounded icon badge + 17pt label (FILL) + muted value/chevron on right.",
      ],
    },
    recommendedTokens: {
      canvasLight: "#F2F2F7",
      surfaceLight: "#FFFFFF",
      canvasDark: "#000000",
      surfaceDark: "#1C1C1E",
      systemBlue: "#007AFF",
    },
  },
  {
    id: "apple_visionos",
    category: "visionos",
    platform: "visionos",
    appliesWhen:
      "Spatial computing / visionOS windows, media players, and floating control ornaments.",
    principles: [
      "Translucent glass windows with restrained specular 1px top/edge rim highlights, never blind blur on every nested child.",
      "Floating pill ornaments detached below/beside the main window for primary playback or tab controls.",
      "Generous spatial hit targets (44–60pt) and high-contrast pure white typography over darkened glass.",
      "Depth via subtle scale, luminosity, and separation rather than heavy black drop shadows.",
    ],
    commonMistakes: [
      "Putting heavy opaque borders or loud gradients on glass windows.",
      "Low-contrast gray text on translucent backgrounds.",
    ],
    constructionRecipes: {
      glass_window: [
        "Rounded 36–44px frame with semi-transparent dark/neutral glass fill, BACKGROUND_BLUR (radius 24–40), and 1px white stroke at 20–30% opacity.",
        "Subtle top INNER_SHADOW (#FFFFFF, opacity 0.2, y: 1, blur: 0) for specular glass edge.",
        "Detached bottom pill ornament (cornerRadius 999) centered 16–24px below the window.",
      ],
    },
    recommendedTokens: {
      glassFill: "#1E222B (opacity 0.68)",
      glassRim: "#FFFFFF (opacity 0.25)",
      textPrimary: "#FFFFFF",
      textSecondary: "#C8CEDB",
    },
  },
  {
    id: "web_dashboard",
    category: "dashboard",
    platform: "web",
    appliesWhen: "SaaS dashboards, analytics, admin consoles, and desktop web applications.",
    principles: [
      "Crisp 8px spacing grid, high information density without clutter, clear KPI focal hierarchy.",
      "Restrained 1px border separation (#E5E7EB light / #27272A dark) with minimal elevation.",
      "Tabular numerals for metrics, clear delta badges (semantic emerald/rose), and scannable left navigation.",
    ],
    commonMistakes: [
      "Rainbow gradients on KPI cards and decorative glows that hurt scannability.",
      "Inconsistent card padding or unaligned grid columns.",
    ],
    constructionRecipes: {
      kpi_card: [
        "Auto-layout VERTICAL card, padding 20px, gap 8px, cornerRadius 12px, 1px subtle border.",
        "Top row: muted 13px label + subtle icon/delta pill.",
        "Primary metric: 28–32px Bold tabular figure + concise comparison footnote.",
      ],
    },
    recommendedTokens: {
      bgDark: "#09090B",
      cardDark: "#18181B",
      borderDark: "#27272A",
      accent: "#3B82F6",
    },
  },
];

export const selectDesignSkills = (
  query: string,
  category?: string,
  platform?: string
): DesignSkill[] => {
  const q = `${query} ${category ?? ""} ${platform ?? ""}`.toLowerCase();
  const scored = DESIGN_SKILLS.map((skill) => {
    let score = 0;
    if (category && skill.category === category.toLowerCase()) score += 4;
    if (platform && skill.platform === platform.toLowerCase()) score += 3;
    for (const token of skill.id.split("_")) {
      if (q.includes(token)) score += 2;
    }
    if (q.includes("roblox") && skill.id === "game_ui_cartoon") score += 4;
    if (
      (q.includes("game") || q.includes("rpg") || q.includes("hud")) &&
      skill.category === "game_ui"
    )
      score += 2;
    if (
      (q.includes("ios") || q.includes("iphone") || q.includes("ipad")) &&
      skill.id === "apple_ios"
    )
      score += 4;
    if ((q.includes("visionos") || q.includes("spatial")) && skill.id === "apple_visionos")
      score += 5;
    if (
      (q.includes("dashboard") || q.includes("saas") || q.includes("analytics")) &&
      skill.id === "web_dashboard"
    )
      score += 4;
    return { skill, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.length > 0 ? scored.slice(0, 2).map((s) => s.skill) : [DESIGN_SKILLS[0]];
};
