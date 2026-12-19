// True WebGL GLSL Shadertoy post-processing overlay for terminal tiles (Ghostty parity).
// Renders animated cursor trails (`iCurrentCursor`, `iPreviousCursor`, `iTimeCursorChange`),
// CRT scanlines/bloom, phosphor glow, or user-supplied Shadertoy fragment shaders on a transparent
// pointer-events:none WebGL canvas overlaid on the focused terminal tile.

import { useEffect, useRef } from "denext";
import {
  buildFragmentShaderSource,
  type GlslShaderConfig,
  hexToRgbVec3,
  VERTEX_SHADER_SRC,
} from "../lib/terminal-shaders.ts";

export interface TerminalShaderCanvasProps {
  config: GlslShaderConfig;
  accentHex: string;
  reducedMotion?: boolean;
  /** Returns cursor rect in host CSS px for animated cursor-trail uniforms. */
  getCursorRect?: () => {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  onCompileError?(error: string | null): void;
}

export function TerminalShaderCanvas(props: TerminalShaderCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorFnRef = useRef(props.getCursorRect);
  cursorFnRef.current = props.getCursorRect;
  const errFnRef = useRef(props.onCompileError);
  errFnRef.current = props.onCompileError;

  const fragSrc = buildFragmentShaderSource(props.config);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !fragSrc || props.reducedMotion) {
      errFnRef.current?.(null);
      return;
    }
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh) || "Shader compilation failed";
        gl.deleteShader(sh);
        throw new Error(log);
      }
      return sh;
    };

    let program: WebGLProgram | null = null;
    let vs: WebGLShader | null = null;
    let fs: WebGLShader | null = null;
    let buf: WebGLBuffer | null = null;
    try {
      vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      fs = compile(gl.FRAGMENT_SHADER, fragSrc);
      program = gl.createProgram();
      if (!vs || !fs || !program) throw new Error("WebGL init failed");
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) || "Shader link failed");
      }
      errFnRef.current?.(null);
    } catch (e) {
      errFnRef.current?.(e instanceof Error ? e.message : String(e));
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (program) gl.deleteProgram(program);
      return;
    }

    gl.useProgram(program);
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const aPos = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(program, "iResolution");
    const uTime = gl.getUniformLocation(program, "iTime");
    const uCur = gl.getUniformLocation(program, "iCurrentCursor");
    const uPrev = gl.getUniformLocation(program, "iPreviousCursor");
    const uChanged = gl.getUniformLocation(program, "iTimeCursorChange");
    const uAccent = gl.getUniformLocation(program, "iAccentColor");

    const accent = hexToRgbVec3(props.accentHex);
    const startMs = performance.now();
    let curRect = { x: 0, y: 0, width: 8, height: 16 };
    let prevRect = { ...curRect };
    let changedAtSec = -10;
    let rafId = 0;

    const frame = () => {
      const parent = canvas.parentElement;
      if (parent) {
        const w = Math.max(1, Math.round(parent.clientWidth));
        const h = Math.max(1, Math.round(parent.clientHeight));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
      }
      const nowSec = (performance.now() - startMs) / 1000;
      const latest = cursorFnRef.current?.();
      if (latest) {
        // Flip Y from DOM top-left to GL bottom-left coordinates.
        const glY = canvas.height - latest.y - latest.height;
        if (
          Math.abs(latest.x - curRect.x) > 0.5 ||
          Math.abs(glY - curRect.y) > 0.5
        ) {
          prevRect = { ...curRect };
          curRect = {
            x: latest.x,
            y: glY,
            width: latest.width,
            height: latest.height,
          };
          changedAtSec = nowSec;
        }
      }

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (uRes) gl.uniform3f(uRes, canvas.width, canvas.height, 1);
      if (uTime) gl.uniform1f(uTime, nowSec);
      if (uCur) {
        gl.uniform4f(uCur, curRect.x, curRect.y, curRect.width, curRect.height);
      }
      if (uPrev) {
        gl.uniform4f(
          uPrev,
          prevRect.x,
          prevRect.y,
          prevRect.width,
          prevRect.height,
        );
      }
      if (uChanged) gl.uniform1f(uChanged, changedAtSec);
      if (uAccent) gl.uniform3f(uAccent, accent[0], accent[1], accent[2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
      if (buf) gl.deleteBuffer(buf);
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (program) gl.deleteProgram(program);
    };
  }, [fragSrc, props.accentHex, props.reducedMotion]);

  if (!fragSrc || props.reducedMotion) return null;
  return (
    <canvas
      ref={canvasRef}
      class="terminal-glsl-canvas"
      data-testid="terminal-glsl-canvas"
      aria-hidden="true"
    />
  );
}
