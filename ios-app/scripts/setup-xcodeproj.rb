# 把 Awen 自己的原生文件和分享扩展接进 Capacitor 生成的 Xcode 工程（可重复跑，已经接过的不会重复加）。
# 只在重新 `npx cap add ios` 之后需要：  gem install --user-install xcodeproj && ruby ios-app/scripts/setup-xcodeproj.rb
Encoding.default_external = Encoding::UTF_8
require 'xcodeproj'

ROOT = File.expand_path('../ios/App', __dir__)
project = Xcodeproj::Project.open(File.join(ROOT, 'App.xcodeproj'))
app = project.targets.find { |t| t.name == 'App' } or abort('找不到 App target')
app_group = project.main_group['App'] or abort('找不到 App 分组')

%w[AwenViewController.swift AwenNativePlugin.swift PushCenter.swift ShareInbox.swift].each do |f|
  next if app_group.files.any? { |x| x.path == f }
  ref = app_group.new_reference(f)
  app.add_file_references([ref])
end
app_group.new_reference('App.entitlements') unless app_group.files.any? { |x| x.path == 'App.entitlements' }

BUNDLE = 'app.errand.awen'
app.build_configurations.each do |c|
  s = c.build_settings
  s['CODE_SIGN_ENTITLEMENTS'] = 'App/App.entitlements'
  s['CODE_SIGN_STYLE'] = 'Automatic'
  s['TARGETED_DEVICE_FAMILY'] = '1'
  s['INFOPLIST_KEY_CFBundleDisplayName'] = 'Awen'
end

ext = project.targets.find { |t| t.name == 'ShareExtension' }
unless ext
  ext = project.new_target(:app_extension, 'ShareExtension', :ios, '16.0', nil, :swift)
  group = project.main_group['ShareExtension'] || project.main_group.new_group('ShareExtension', 'ShareExtension')
  src = group.new_reference('ShareViewController.swift')
  group.new_reference('Info.plist')
  group.new_reference('ShareExtension.entitlements')
  ext.add_file_references([src])
  # 嵌进主 App
  embed = app.copy_files_build_phases.find { |p| p.name == 'Embed Foundation Extensions' } ||
          app.new_copy_files_build_phase('Embed Foundation Extensions')
  embed.dst_subfolder_spec = Xcodeproj::Constants::COPY_FILES_BUILD_PHASE_DESTINATIONS[:plug_ins]
  bf = embed.add_file_reference(ext.product_reference, true)
  bf.settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
  app.add_dependency(ext)
end
ext.build_configurations.each do |c|
  s = c.build_settings
  s['PRODUCT_BUNDLE_IDENTIFIER'] = "#{BUNDLE}.share"
  s['PRODUCT_NAME'] = '$(TARGET_NAME)'
  s['INFOPLIST_FILE'] = 'ShareExtension/Info.plist'
  s['CODE_SIGN_ENTITLEMENTS'] = 'ShareExtension/ShareExtension.entitlements'
  s['CODE_SIGN_STYLE'] = 'Automatic'
  s['SWIFT_VERSION'] = '5.0'
  s['IPHONEOS_DEPLOYMENT_TARGET'] = '16.0'
  s['TARGETED_DEVICE_FAMILY'] = '1'
  s['SKIP_INSTALL'] = 'YES'
  s['APPLICATION_EXTENSION_API_ONLY'] = 'YES'
  s['GENERATE_INFOPLIST_FILE'] = 'NO'
  s['LD_RUNPATH_SEARCH_PATHS'] = ['$(inherited)', '@executable_path/Frameworks', '@executable_path/../../Frameworks']
end
# 版本号放在工程级：App 和分享扩展必须一致（上传 TestFlight 时会核对）。build-ipa.sh 打包时用命令行参数覆盖
app_ver = app.build_configurations.first.build_settings['MARKETING_VERSION'] || '1.0'
app_build = app.build_configurations.first.build_settings['CURRENT_PROJECT_VERSION'] || '1'
project.build_configurations.each do |c|
  c.build_settings['MARKETING_VERSION'] ||= app_ver
  c.build_settings['CURRENT_PROJECT_VERSION'] ||= app_build
end
[app, ext].each do |t|
  t.build_configurations.each do |c|
    c.build_settings.delete('MARKETING_VERSION')
    c.build_settings.delete('CURRENT_PROJECT_VERSION')
  end
end
project.save
puts '已更新 App.xcodeproj'
