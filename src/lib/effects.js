// Rounded-corner alpha mask for the blurred glass layer.
// Shell.BlurEffect has no corner radius, so the blurred wallpaper is clipped
// to a rounded rectangle with this tiny fragment shader (same technique as
// GNOME Shell's own lightbox.js RadialShaderEffect).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

const DECLARATIONS = `
uniform float width;
uniform float height;
uniform float radius;
`;

const CODE = `
vec2 size = vec2(width, height);
vec2 p = cogl_tex_coord_in[0].xy * size;
vec2 q = abs(p - size * 0.5) - (size * 0.5 - vec2(radius));
float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
cogl_color_out *= clamp(0.5 - d, 0.0, 1.0);
`;

export const RoundedMaskEffect = GObject.registerClass(
class RoundedMaskEffect extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE);
    }

    setGeometry(width, height, radius) {
        this.set_uniform_float('width', 1, [Math.max(1, width)]);
        this.set_uniform_float('height', 1, [Math.max(1, height)]);
        this.set_uniform_float('radius', 1, [Math.max(0, Math.min(radius, width / 2, height / 2))]);
        this.queue_repaint();
    }
});
