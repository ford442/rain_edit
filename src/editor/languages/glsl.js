// @ts-check
/**
 * GLSL (ES 1.00 / ES 3.00 / desktop core) Monarch tokenizer + language
 * configuration. Monaco ships no first-party GLSL, so this small, data-only
 * module fills the gap without pulling in a heavier grammar or editor.
 *
 * Pure data: no `monaco-editor` import, so tests can load it in Node.
 * `src/editor/setupMonaco.js` is the only place that registers it.
 */

/** Language id used for `.glsl`, `.frag`, `.vert`, `.fs`, `.vs`, `.comp`. */
export const GLSL_LANGUAGE_ID = "glsl";

export const GLSL_EXTENSIONS = Object.freeze([
  ".glsl",
  ".frag",
  ".vert",
  ".fs",
  ".vs",
  ".comp",
  ".geom",
  ".tesc",
  ".tese",
]);

export const GLSL_KEYWORDS = Object.freeze([
  "attribute", "break", "case", "centroid", "const", "continue", "default",
  "discard", "do", "else", "flat", "for", "highp", "if", "in", "inout",
  "invariant", "layout", "lowp", "mediump", "noperspective", "out",
  "precise", "precision", "return", "sample", "smooth", "struct", "subroutine",
  "switch", "uniform", "buffer", "shared", "coherent", "volatile", "restrict",
  "readonly", "writeonly", "varying", "while", "true", "false",
]);

export const GLSL_TYPES = Object.freeze([
  "void", "bool", "int", "uint", "float", "double",
  "vec2", "vec3", "vec4", "dvec2", "dvec3", "dvec4",
  "bvec2", "bvec3", "bvec4", "ivec2", "ivec3", "ivec4", "uvec2", "uvec3", "uvec4",
  "mat2", "mat3", "mat4", "mat2x2", "mat2x3", "mat2x4", "mat3x2", "mat3x3",
  "mat3x4", "mat4x2", "mat4x3", "mat4x4",
  "sampler2D", "sampler3D", "samplerCube", "sampler2DShadow", "samplerCubeShadow",
  "sampler2DArray", "sampler2DArrayShadow", "isampler2D", "isampler3D",
  "isamplerCube", "isampler2DArray", "usampler2D", "usampler3D", "usamplerCube",
  "usampler2DArray", "samplerExternalOES", "image2D", "image3D", "imageCube",
]);

export const GLSL_BUILTINS = Object.freeze([
  // Built-in variables
  "gl_Position", "gl_PointSize", "gl_FragCoord", "gl_FrontFacing", "gl_FragColor",
  "gl_FragData", "gl_FragDepth", "gl_PointCoord", "gl_VertexID", "gl_InstanceID",
  "gl_GlobalInvocationID", "gl_LocalInvocationID", "gl_WorkGroupID",
  // Built-in functions
  "radians", "degrees", "sin", "cos", "tan", "asin", "acos", "atan", "sinh",
  "cosh", "tanh", "asinh", "acosh", "atanh", "pow", "exp", "log", "exp2",
  "log2", "sqrt", "inversesqrt", "abs", "sign", "floor", "trunc", "round",
  "roundEven", "ceil", "fract", "mod", "modf", "min", "max", "clamp", "mix",
  "step", "smoothstep", "isnan", "isinf", "floatBitsToInt", "intBitsToFloat",
  "length", "distance", "dot", "cross", "normalize", "faceforward", "reflect",
  "refract", "matrixCompMult", "outerProduct", "transpose", "determinant",
  "inverse", "lessThan", "lessThanEqual", "greaterThan", "greaterThanEqual",
  "equal", "notEqual", "any", "all", "not", "texture", "textureLod",
  "textureProj", "textureSize", "texelFetch", "textureGrad", "texture2D",
  "texture2DLod", "textureCube", "dFdx", "dFdy", "fwidth",
]);

/**
 * Monarch tokenizer. Token names map onto the stock theme scopes
 * (keyword / type / predefined / number / string / comment / delimiter),
 * so the transparent theme colours GLSL like the other languages.
 * @type {Record<string, any>}
 */
export const glslMonarch = {
  defaultToken: "",
  tokenPostfix: ".glsl",
  keywords: GLSL_KEYWORDS,
  typeKeywords: GLSL_TYPES,
  builtins: GLSL_BUILTINS,
  operators: [
    "=", ">", "<", "!", "~", "?", ":", "==", "<=", ">=", "!=", "&&", "||",
    "++", "--", "+", "-", "*", "/", "&", "|", "^", "%", "<<", ">>", "+=",
    "-=", "*=", "/=", "&=", "|=", "^=", "%=", "<<=", ">>=",
  ],
  symbols: /[=><!~?:&|+\-*/^%]+/,
  integersuffix: /[uU]?/,
  floatsuffix: /[fF]?/,
  tokenizer: {
    root: [
      // Preprocessor: #version, #define, #ifdef, #pragma, …
      [/^\s*#\s*\w+.*$/, "keyword.directive"],
      [
        /[a-zA-Z_]\w*/,
        {
          cases: {
            "@typeKeywords": "type",
            "@keywords": "keyword",
            "@builtins": "predefined",
            "@default": "identifier",
          },
        },
      ],
      { include: "@whitespace" },
      [/[{}()[\]]/, "@brackets"],
      [/@symbols/, { cases: { "@operators": "operator", "@default": "" } }],
      [/\d*\.\d+([eE][-+]?\d+)?@floatsuffix/, "number.float"],
      [/\d+\.\d*([eE][-+]?\d+)?@floatsuffix/, "number.float"],
      [/\d+[eE][-+]?\d+@floatsuffix/, "number.float"],
      [/0[xX][0-9a-fA-F]+@integersuffix/, "number.hex"],
      [/0[0-7]+@integersuffix/, "number.octal"],
      [/\d+@integersuffix/, "number"],
      [/[;,.]/, "delimiter"],
    ],
    whitespace: [
      [/[ \t\r\n]+/, ""],
      [/\/\*/, "comment", "@comment"],
      [/\/\/.*$/, "comment"],
    ],
    comment: [
      [/[^/*]+/, "comment"],
      [/\*\//, "comment", "@pop"],
      [/[/*]/, "comment"],
    ],
  },
};

/** Brackets, comments and auto-closing pairs for GLSL. */
export const glslLanguageConfiguration = {
  comments: { lineComment: "//", blockComment: /** @type {[string, string]} */ (["/*", "*/"]) },
  brackets: /** @type {[string, string][]} */ ([
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ]),
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: "/*", close: " */", notIn: ["comment"] },
  ],
  surroundingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
  ],
};
