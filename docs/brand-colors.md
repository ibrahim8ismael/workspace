# Gather Lite brand colors

The shared color tokens for the web platform live in `apps/web/styles.css`. Feature styles should use these tokens when a color serves the same role. The office map may keep environment-specific colors where changing them would make presence or room states harder to distinguish.

## Core palette

| Token | Value | Role |
| --- | --- | --- |
| `--brand-ink` | `#0A0A0A` | Primary actions and strong text |
| `--brand-ink-hover` | `#1F1F1F` | Hover for primary actions |
| `--brand-cream` | `#FFFAF0` | Page canvas |
| `--brand-cream-soft` | `#FAF5E8` | Secondary surface |
| `--brand-card` | `#F5F0E0` | Quiet card surface |
| `--brand-raised` | `#FFFFFF` | Raised panels and form fields |
| `--brand-text` | `#0A0A0A` | Primary text |
| `--brand-body` | `#3A3A3A` | Supporting body text |
| `--brand-muted` | `#6A6A6A` | Secondary text |
| `--brand-muted-soft` | `#9A9A9A` | Tertiary text and hints |
| `--brand-line` | `#E5E5E5` | Control and card borders |
| `--brand-line-soft` | `#F0F0F0` | Quiet dividers |
| `--brand-teal` | `#1A3A3A` | Brand surface and secondary emphasis |
| `--brand-lavender` | `#B8A4ED` | Selected states and decorative accents |
| `--brand-pink` | `#FF4D8B` | High-energy accent, with dark text |
| `--brand-peach` | `#FFB084` | Warm accent, with dark text |
| `--brand-ochre` | `#E8B94A` | Warm accent, with dark text |
| `--brand-mint` | `#A4D4C5` | Soft accent and success surface |
| `--brand-coral` | `#FF6B5A` | Error accent |

The primary button uses ink with white text. The secondary button uses the raised surface with primary text and a visible border. Lavender indicates selection with dark text. Focus uses teal on light surfaces and lavender in dark mode. Error, warning, and success states pair color with text or an icon.

## Feedback colors

`--feedback-success` is `#16803C`, `--feedback-warning` is `#9A5B00`, and `--feedback-error` is `#B42318`. These darker foreground colors keep status text legible on pale tinted backgrounds. Status dots in the office retain their distinct state colors and are accompanied by labels or controls.

## Theme behavior

The light theme uses the cream canvas, white raised panels, ink text, and hairline borders. The dark theme keeps its dark surfaces and light text, while using lavender for the primary accent and visible focus ring. Feature-specific CSS should reference the shared tokens for page canvas, surfaces, text, borders, and actions.
