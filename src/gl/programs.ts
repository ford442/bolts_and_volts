import { INSTANCE_BYTES, type SpriteBatch } from './spriteBatch';
import type { TextureObject } from './textures';

/**
 * The two shader programs and their geometry: instanced sprites (tex.vert/frag.glsl) and the full-screen parallax
 * background (background.vert/frag.glsl). `init` builds every GL object and the constant pipeline state; it runs at
 * construction and again after a context restore.
 */

export type ShaderSources = { spriteVs: string; spriteFs: string; bgVs: string; bgFs: string };

/** Draw-call counters from the most recent `drawScene` (all programs). */
export type DrawStats = { drawCalls: number; instances: number };

/** A screen-filling layer that scrolls with the camera (see background.frag.glsl). */
export type ParallaxDraw = {
  texture: TextureObject;
  scrollFactorX: number;
  scrollFactorY: number;
  scale: number;
  offsetY: number;
};

// Fixed attribute slots, matching the `layout(location = N)` qualifiers in tex.vert.glsl.
const SPRITE_POSITION_LOCATION = 0;
const SPRITE_TEXCOORD_LOCATION = 1;
const SPRITE_INSTANCE_FIRST_LOCATION = 2; // a_model, a_frame, a_sheet, a_tint: four vec4s
const SPRITE_INSTANCE_VEC4S = 4;

export class Programs {
  private sprite!: WebGLProgram;
  private spriteCamera: WebGLUniformLocation | null = null;
  private spriteProjection: WebGLUniformLocation | null = null;
  private background!: WebGLProgram;
  private backgroundPosition = -1;
  private backgroundUniforms!: {
    camera: WebGLUniformLocation | null;
    textureSize: WebGLUniformLocation | null;
    resolution: WebGLUniformLocation | null;
    scrollFactor: WebGLUniformLocation | null;
    scale: WebGLUniformLocation | null;
    offsetY: WebGLUniformLocation | null;
  };
  private spriteVao: WebGLVertexArrayObject | null = null;
  private backgroundVao: WebGLVertexArrayObject | null = null;
  private instanceBuffer: WebGLBuffer | null = null;
  private instanceBufferBytes = 0;

  private readonly gl: WebGL2RenderingContext;
  private readonly sources: ShaderSources;

  constructor(gl: WebGL2RenderingContext, sources: ShaderSources) {
    this.gl = gl;
    this.sources = sources;
  }

  /** Every GL object and every piece of one-time state, built from scratch. */
  init(): void {
    const gl = this.gl;
    // Pipeline state that never changes, set once instead of per draw call.
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // odd-width typed-array uploads
    gl.enable(gl.BLEND);
    // Textures are premultiplied (textures.ts) and both fragment shaders output premultiplied colour.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    const { spriteVs, spriteFs, bgVs, bgFs } = this.sources;
    this.sprite = this.link(spriteVs, spriteFs);
    this.spriteCamera = gl.getUniformLocation(this.sprite, 'u_camera_position');
    this.spriteProjection = gl.getUniformLocation(this.sprite, 'u_projection');
    this.background = this.link(bgVs, bgFs);
    this.backgroundPosition = gl.getAttribLocation(this.background, 'a_position');
    const uniform = (name: string) => gl.getUniformLocation(this.background, name);
    this.backgroundUniforms = {
      camera: uniform('u_camera_position'),
      textureSize: uniform('u_texture_size'),
      resolution: uniform('u_resolution'),
      scrollFactor: uniform('u_scroll_factor'),
      scale: uniform('u_scale'),
      offsetY: uniform('u_offset_y'),
    };
    this.setupGeometry();
    // Both programs sample unit 0 only.
    gl.useProgram(this.background);
    gl.uniform1i(uniform('u_texture'), 0);
    this.useSprite();
    gl.uniform1i(gl.getUniformLocation(this.sprite, 'u_texture'), 0);
  }

  /** The sprite projection. Uniforms persist per program, so this covers every later draw. */
  setProjection(projection: Float32Array): void {
    this.useSprite();
    this.gl.uniformMatrix4fv(this.spriteProjection, false, projection);
  }

  /**
   * Draw everything in `batch`: one buffer upload, then one `drawArraysInstanced` per run of same-texture sprites (in
   * paint order). Resets the batch.
   */
  drawSprites(batch: SpriteBatch<TextureObject>, camera: { x: number; y: number }, stats: DrawStats): void {
    if (batch.count === 0) return;
    const gl = this.gl;
    this.useSprite();
    gl.uniform2f(this.spriteCamera, camera.x, camera.y);
    const data = batch.instanceData();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    if (data.byteLength > this.instanceBufferBytes) {
      // Grow with headroom so a level with a few more sprites next frame does not reallocate again.
      this.instanceBufferBytes = Math.max(data.byteLength * 2, INSTANCE_BYTES * 256);
      gl.bufferData(gl.ARRAY_BUFFER, this.instanceBufferBytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    for (const range of batch.ranges) {
      const base = range.first * INSTANCE_BYTES;
      // WebGL2 has no base-instance draw, so each range points the instance attributes at its first instance.
      for (let i = 0; i < SPRITE_INSTANCE_VEC4S; i++) {
        gl.vertexAttribPointer(SPRITE_INSTANCE_FIRST_LOCATION + i, 4, gl.FLOAT, false, INSTANCE_BYTES, base + i * 16);
      }
      gl.bindTexture(gl.TEXTURE_2D, range.texture.texture);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, range.count);
      stats.drawCalls++;
    }
    stats.instances += batch.count;
    batch.reset();
  }

  /** One full-screen parallax layer over a `resolution`-sized drawing buffer. */
  drawParallax(layer: ParallaxDraw, camera: { x: number; y: number }, resolution: { width: number; height: number }, stats: DrawStats): void {
    const gl = this.gl;
    const u = this.backgroundUniforms;
    gl.useProgram(this.background);
    gl.bindVertexArray(this.backgroundVao);
    gl.bindTexture(gl.TEXTURE_2D, layer.texture.texture);
    gl.uniform2f(u.camera, camera.x, camera.y);
    gl.uniform2f(u.textureSize, layer.texture.width, layer.texture.height);
    gl.uniform2f(u.resolution, resolution.width, resolution.height);
    gl.uniform2f(u.scrollFactor, layer.scrollFactorX, layer.scrollFactorY);
    gl.uniform1f(u.scale, layer.scale);
    gl.uniform1f(u.offsetY, layer.offsetY);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    stats.drawCalls++;
  }

  /** The sprite VAO must be bound whenever sprites are drawn, so the two always switch together. */
  private useSprite(): void {
    this.gl.useProgram(this.sprite);
    this.gl.bindVertexArray(this.spriteVao);
  }

  private link(vertexSource: string, fragmentSource: string): WebGLProgram {
    const gl = this.gl;
    const program = gl.createProgram()!;
    gl.attachShader(program, this.compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, this.compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  private compile(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`Shader compile error: ${gl.getShaderInfoLog(shader)}`);
    }
    return shader;
  }

  private setupGeometry(): void {
    const gl = this.gl;
    const staticBuffer = (data: number[]) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      return buffer;
    };
    const unitSquarePositions = staticBuffer([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5]);
    const unitSquareTexCoords = staticBuffer([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]);
    const fullScreenQuad = staticBuffer([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    this.instanceBuffer = gl.createBuffer();
    this.instanceBufferBytes = 0;

    // One VAO per quad kind records the attribute wiring once; drawing then only binds it with its program.
    this.spriteVao = gl.createVertexArray();
    gl.bindVertexArray(this.spriteVao);
    this.bindQuadAttribute(SPRITE_POSITION_LOCATION, unitSquarePositions);
    this.bindQuadAttribute(SPRITE_TEXCOORD_LOCATION, unitSquareTexCoords);
    // Per-instance vec4s. Their pointers are set per texture range in `drawSprites`.
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    for (let i = 0; i < SPRITE_INSTANCE_VEC4S; i++) {
      const location = SPRITE_INSTANCE_FIRST_LOCATION + i;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, INSTANCE_BYTES, i * 16);
      gl.vertexAttribDivisor(location, 1);
    }
    this.backgroundVao = gl.createVertexArray();
    gl.bindVertexArray(this.backgroundVao);
    this.bindQuadAttribute(this.backgroundPosition, fullScreenQuad);
    gl.bindVertexArray(null);
  }

  private bindQuadAttribute(location: number, buffer: WebGLBuffer | null): void {
    if (location < 0) return; // attribute optimised out of the shader
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer);
    this.gl.enableVertexAttribArray(location);
    this.gl.vertexAttribPointer(location, 2, this.gl.FLOAT, false, 0, 0);
  }
}
