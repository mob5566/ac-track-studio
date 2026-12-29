export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

/**
 * 16-float 4x4 transform matrix (DirectX row-major / row-vector layout;
 * translation stored at indices [12, 13, 14] — element-for-element identical
 * to Three.js Matrix4.elements and glTF 2.0 column-major matrices).
 */
export type Mat4 = Float32Array;
