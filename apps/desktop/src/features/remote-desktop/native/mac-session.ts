import { userInfo } from "node:os";
import koffi from "koffi";

function loadSessionApi() {
  const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
  const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
  return {
    copySession: cg.func("void *CGSessionCopyCurrentDictionary(void)"),
    string: cf.func("void *CFStringCreateWithCString(void *, const char *, uint32_t)"),
    lookup: cf.func("const void *CFDictionaryGetValue(const void *, const void *)"),
    typeId: cf.func("uintptr_t CFGetTypeID(const void *)"),
    booleanId: cf.func("uintptr_t CFBooleanGetTypeID(void)"),
    booleanValue: cf.func("uint8_t CFBooleanGetValue(const void *)"),
    numberId: cf.func("uintptr_t CFNumberGetTypeID(void)"),
    numberValue: cf.func("uint8_t CFNumberGetValue(const void *, intptr_t, void *)"),
    release: cf.func("void CFRelease(const void *)"),
  };
}

let api: ReturnType<typeof loadSessionApi> | undefined;

/** Confirms console ownership. The caller independently checks local unlock evidence. */
export function isMacConsoleSession(): boolean {
  try {
    const cf = (api ??= loadSessionApi());
    const session = cf.copySession();
    if (!session) return false;
    try {
      function value(key: string) {
        const name = cf.string(null, key, 0x08000100); // kCFStringEncodingUTF8
        if (!name) return null;
        try {
          return cf.lookup(session, name);
        } finally {
          cf.release(name);
        }
      }
      function isTrue(key: string) {
        const flag = value(key);
        return flag != null && cf.typeId(flag) === cf.booleanId() && cf.booleanValue(flag) === 1;
      }
      // CGSession.h defines these keys as string literals, including the extra S in OnConsole.
      if (!isTrue("kCGSSessionOnConsoleKey") || !isTrue("kCGSessionLoginDoneKey")) return false;
      const owner = value("kCGSSessionUserIDKey");
      if (owner == null || cf.typeId(owner) !== cf.numberId()) return false;
      const uid = new BigInt64Array(1);
      return cf.numberValue(owner, 4, uid) === 1 && uid[0] === BigInt(userInfo().uid); // kCFNumberSInt64Type
    } finally {
      cf.release(session);
    }
  } catch {
    return false;
  }
}
