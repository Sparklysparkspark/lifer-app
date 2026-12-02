// Metro resolves an image import to an asset reference the Image component takes.
declare module "*.png" {
  const source: import("react-native").ImageSourcePropType;
  export default source;
}
