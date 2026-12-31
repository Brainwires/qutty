function n(){let t=globalThis.navigator;return t?/iPad|iPhone|iPod/.test(String(t.userAgent??""))?!0:t.platform==="MacIntel"&&Number(t.maxTouchPoints)>1:!1}export{n as a};
