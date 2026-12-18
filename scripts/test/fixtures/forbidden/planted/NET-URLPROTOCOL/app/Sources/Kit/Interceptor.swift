import Foundation

final class Interceptor: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
}

func registerInterceptor() {
    URLProtocol.registerClass(Interceptor.self)
}
