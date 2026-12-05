const { AndroidConfig, withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');

module.exports = function withAndroidBuild(config) {
  const displayPermission = 'android.permission.WRITE_SECURE_SETTINGS';
  config = withAndroidManifest(config, mod => {
    AndroidConfig.Permissions.removePermissions(mod.modResults, [displayPermission]);
    if (process.env.PENELOPE_EXPERIMENTAL_GRAYSCALE === '1') {
      AndroidConfig.Permissions.ensurePermission(mod.modResults, displayPermission);
    }
    return mod;
  });
  return withAppBuildGradle(config, mod => {
    const source = mod.modResults.contents;
    if (source.includes('CMAKE_OBJECT_PATH_MAX')) {
      mod.modResults.contents = source.replace(/CMAKE_OBJECT_PATH_MAX=\d+/, 'CMAKE_OBJECT_PATH_MAX=248');
    } else {
      mod.modResults.contents = source.replace(
        /defaultConfig\s*\{/,
        match => match + '\n        externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=248" } }',
      );
    }
    return mod;
  });
};
