// Animation and gesture support for the `m.*` components, loaded by the
// LazyMotion in main.jsx after the first render, so it stays out of the main
// bundle. No layout or drag animations: those need domMax.
import { domAnimation } from "motion/react";

export default domAnimation;
