# An Xcode project with nothing but the UI test, so that the app's own one stays as Expo makes it.
#   ruby make-project.rb <folder>
require "xcodeproj"

project = Xcodeproj::Project.new(File.join(ARGV.fetch(0), "DemoCheck.xcodeproj"))
target = project.new_target(:ui_test_bundle, "DemoCheck", :ios, "16.4")
target.add_file_references([project.new_file(File.join(__dir__, "OpenEveryDemo.swift"))])
target.build_configurations.each do |configuration|
  configuration.build_settings.merge!(
    "PRODUCT_BUNDLE_IDENTIFIER" => "livechart.democheck",
    "GENERATE_INFOPLIST_FILE" => "YES",
    "SWIFT_VERSION" => "5.0",
    "CODE_SIGNING_ALLOWED" => "NO",
  )
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_test_target(target)
scheme.save_as(project.path, "DemoCheck")
