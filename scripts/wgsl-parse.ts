// Static WGSL syntax/parse validation using wgsl_reflect's parser.
import { RAYTRACE_WGSL } from '../src/gpu/raytrace-wgsl';
import { WgslReflect } from '../node_modules/wgsl_reflect/wgsl_reflect.module.js';

try {
  const reflect = new WgslReflect(RAYTRACE_WGSL);
  console.log('WGSL PARSE OK, length=', RAYTRACE_WGSL.length);
  console.log('entryPoints:', (reflect.entryPoints ?? []).map((e: { name: string }) => e.name));
  console.log('structs:', (reflect.structs ?? []).map((s: { name: string }) => s.name));
  console.log('functions:', (reflect.functions ?? []).map((f: { name: string }) => f.name));
  // basic balance checks
  for (const [open, close] of [['{', '}'], ['(', ')'], ['[', ']']] as const) {
    const noStr = RAYTRACE_WGSL.replace(/`[\s\S]*?`/g, '');
    const a = (noStr.match(new RegExp('\\' + open, 'g')) ?? []).length;
    const b = (noStr.match(new RegExp('\\' + close, 'g')) ?? []).length;
    console.log(`balance ${open}${close}: ${a} vs ${b} ${a === b ? 'OK' : 'MISMATCH'}`);
  }
} catch (e) {
  console.error('WGSL PARSE FAIL:', (e as Error).message);
  process.exit(1);
}
