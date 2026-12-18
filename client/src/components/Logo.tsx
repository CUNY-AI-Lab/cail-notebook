// The Lab's logo: the colour lockup on light, the white one on dark (prefers-color-scheme). The
// files colour their shapes with fill attributes, not an inner <style>, so they render the same
// under the app's CSP however they are opened.
import horizontalColor from "../assets/logos/cail-horizontal-color.svg";
import horizontalWhite from "../assets/logos/cail-horizontal-white.svg";
import verticalColor from "../assets/logos/cail-vertical-color.svg";
import verticalWhite from "../assets/logos/cail-vertical-white.svg";

export function Logo({ vertical = false }: { vertical?: boolean }) {
  return (
    <picture className={vertical ? "logo logo-vertical" : "logo"}>
      <source srcSet={vertical ? verticalWhite : horizontalWhite} media="(prefers-color-scheme: dark)" />
      <img src={vertical ? verticalColor : horizontalColor} alt="CUNY AI Lab" width={vertical ? 144 : 116} height={vertical ? 96 : 26} />
    </picture>
  );
}
